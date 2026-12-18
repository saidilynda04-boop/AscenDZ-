require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");
const { pool, query } = require("./db");
const { createPreliminaryGuidance } = require("./ai");

const app = express();
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : true }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.warn("ATTENTION : configurez JWT_SECRET avec au moins 32 caractères dans .env");
}
const tokenSecret = JWT_SECRET || "development-only-secret-change-before-deploy-123456";
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false,
  message: { error: "Trop de tentatives. Réessayez dans 15 minutes." } });

async function ensureAdmin() {
  const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn("ADMIN_EMAIL / ADMIN_PASSWORD non définis : aucun administrateur initial créé.");
    return;
  }
  if (password.length < 12) throw new Error("ADMIN_PASSWORD doit contenir au moins 12 caractères.");
  const hash = await bcrypt.hash(password, 12);
  await query(`INSERT INTO admin_users(email,password_hash,full_name)
    VALUES($1,$2,'Administrateur AscenDZ')
    ON CONFLICT(email) DO NOTHING`, [email.toLowerCase(), hash]);
  console.log("Compte administrateur initial vérifié.");
}
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    if (!token) throw new Error("missing");
    req.admin = jwt.verify(token, tokenSecret);
    next();
  } catch {
    res.status(401).json({ error: "Session expirée ou non authentifiée." });
  }
}
async function audit(adminId, action, type, id, details = {}) {
  await query("INSERT INTO audit_logs(admin_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5)",
    [adminId, action, type, id || null, JSON.stringify(details)]);
}
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

app.get("/api/health", asyncRoute(async (_req,res) => {
  await query("SELECT 1");
  res.json({ status: "ok", database: "connected", version: "2.0.0" });
}));

// Authentification administrateur
app.post("/api/admin/login", loginLimiter, asyncRoute(async (req,res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const result = await query("SELECT * FROM admin_users WHERE email=$1 AND is_active=TRUE", [email]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: "Identifiants incorrects." });
  }
  await query("UPDATE admin_users SET last_login_at=NOW() WHERE id=$1", [user.id]);
  const token = jwt.sign({ id:user.id, email:user.email, role:user.role, name:user.full_name }, tokenSecret, { expiresIn:"8h" });
  await audit(user.id, "login", "admin", user.id);
  res.json({ token, admin:{ id:user.id, name:user.full_name, email:user.email, role:user.role } });
}));
app.get("/api/admin/me", auth, asyncRoute(async (req,res) => {
  const {rows}=await query("SELECT id,full_name,email,role,last_login_at FROM admin_users WHERE id=$1 AND is_active=TRUE",[req.admin.id]);
  if (!rows[0]) return res.status(401).json({error:"Compte désactivé."});
  res.json(rows[0]);
}));
app.post("/api/admin/change-password", auth, asyncRoute(async (req,res) => {
  const {currentPassword,newPassword}=req.body;
  if (!newPassword || String(newPassword).length < 12) return res.status(400).json({error:"Le nouveau mot de passe doit contenir au moins 12 caractères."});
  const r=await query("SELECT password_hash FROM admin_users WHERE id=$1",[req.admin.id]);
  if (!r.rows[0] || !(await bcrypt.compare(String(currentPassword||""),r.rows[0].password_hash))) return res.status(400).json({error:"Mot de passe actuel incorrect."});
  const hash=await bcrypt.hash(String(newPassword),12);
  await query("UPDATE admin_users SET password_hash=$1 WHERE id=$2",[hash,req.admin.id]);
  await audit(req.admin.id,"change_password","admin",req.admin.id);
  res.json({message:"Mot de passe modifié. Reconnectez-vous."});
}));

// Endpoints publics limités : création d'une demande et liste publique des techniciens.
app.get("/api/technicians", asyncRoute(async (_req,res) => {
  const {rows}=await query(`SELECT id,full_name,company,city,rating,is_available,specialties
    FROM technicians WHERE verified=TRUE ORDER BY rating DESC`);
  res.json(rows);
}));
app.post("/api/requests", asyncRoute(async (req,res) => {
  const b=req.body, type=b.request_type || "breakdown";
  if(!b.requester_name || !b.phone || !b.city || !b.description) return res.status(400).json({error:"Nom, téléphone, ville et description obligatoires."});
  if(!["breakdown","installation"].includes(type)) return res.status(400).json({error:"Type de demande invalide."});
  const guidance=createPreliminaryGuidance(b.description);
  const {rows}=await query(`INSERT INTO service_requests
    (requester_name,phone,building_name,city,address,latitude,longitude,request_type,description,floors,building_type,photo_url,ai_category)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id,status,created_at,ai_category`,
    [b.requester_name,b.phone,b.building_name||null,b.city,b.address||null,b.latitude??null,b.longitude??null,type,b.description,b.floors??null,b.building_type||null,b.photo_url||null,guidance.category]);
  res.status(201).json({request:rows[0],guidance});
}));

// Dashboard et gestion réservés aux administrateurs authentifiés.
app.get("/api/admin/dashboard", auth, asyncRoute(async (_req,res) => {
  const [counts, recent, monthly, statuses, techs] = await Promise.all([
    query(`SELECT COUNT(*)::int total,
      COUNT(*) FILTER(WHERE status='pending')::int pending,
      COUNT(*) FILTER(WHERE status='assigned')::int assigned,
      COUNT(*) FILTER(WHERE status='in_progress')::int in_progress,
      COUNT(*) FILTER(WHERE status='completed')::int completed
      FROM service_requests`),
    query(`SELECT id,requester_name,phone,city,request_type,description,status,ai_category,created_at
      FROM service_requests ORDER BY created_at DESC LIMIT 7`),
    query(`SELECT TO_CHAR(date_trunc('month',created_at),'Mon') month,
      COUNT(*)::int total FROM service_requests
      WHERE created_at >= date_trunc('month',NOW()) - INTERVAL '5 months'
      GROUP BY date_trunc('month',created_at) ORDER BY date_trunc('month',created_at)`),
    query(`SELECT status,COUNT(*)::int total FROM service_requests GROUP BY status`),
    query(`SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE is_available)::int available,
      COUNT(*) FILTER(WHERE verified)::int verified FROM technicians`)
  ]);
  res.json({counts:counts.rows[0],recent:recent.rows,monthly:monthly.rows,statuses:statuses.rows,technicians:techs.rows[0]});
}));
app.get("/api/admin/requests", auth, asyncRoute(async (req,res) => {
  const page=Math.max(1,parseInt(req.query.page)||1), limit=Math.min(100,Math.max(5,parseInt(req.query.limit)||20));
  const offset=(page-1)*limit, status=String(req.query.status||""), search=String(req.query.search||"").trim();
  const params=[], where=[];
  if(status && ["pending","assigned","in_progress","completed","cancelled"].includes(status)){params.push(status);where.push(`r.status=$${params.length}`);}
  if(search){params.push(`%${search}%`);where.push(`(r.requester_name ILIKE $${params.length} OR r.phone ILIKE $${params.length} OR r.city ILIKE $${params.length} OR r.description ILIKE $${params.length})`);}
  const clause=where.length?"WHERE "+where.join(" AND "):"";
  const total=await query(`SELECT COUNT(*)::int total FROM service_requests r ${clause}`,params);
  params.push(limit,offset);
  const {rows}=await query(`SELECT r.*,o.price AS accepted_price,t.full_name AS technician_name
    FROM service_requests r LEFT JOIN offers o ON o.id=r.accepted_offer_id
    LEFT JOIN technicians t ON t.id=o.technician_id ${clause}
    ORDER BY r.created_at DESC LIMIT $${params.length-1} OFFSET $${params.length}`,params);
  res.json({items:rows,total:total.rows[0].total,page,limit,pages:Math.ceil(total.rows[0].total/limit)});
}));
app.get("/api/admin/requests/:id", auth, asyncRoute(async (req,res) => {
  const r=await query("SELECT * FROM service_requests WHERE id=$1",[req.params.id]);
  if(!r.rows[0])return res.status(404).json({error:"Demande introuvable."});
  const offers=await query(`SELECT o.*,t.full_name,t.company,t.city,t.phone FROM offers o JOIN technicians t ON t.id=o.technician_id WHERE o.request_id=$1 ORDER BY o.created_at DESC`,[req.params.id]);
  res.json({request:r.rows[0],offers:offers.rows});
}));
app.patch("/api/admin/requests/:id/status", auth, asyncRoute(async (req,res) => {
  const status=String(req.body.status||"");
  if(!["pending","assigned","in_progress","completed","cancelled"].includes(status))return res.status(400).json({error:"Statut invalide."});
  const {rows}=await query("UPDATE service_requests SET status=$1 WHERE id=$2 RETURNING id,status",[status,req.params.id]);
  if(!rows[0])return res.status(404).json({error:"Demande introuvable."});
  await audit(req.admin.id,"update_status","service_request",Number(req.params.id),{status});
  res.json(rows[0]);
}));
app.get("/api/admin/technicians", auth, asyncRoute(async (_req,res) => {
  const {rows}=await query("SELECT * FROM technicians ORDER BY created_at DESC");
  res.json(rows);
}));
app.post("/api/admin/technicians", auth, asyncRoute(async (req,res) => {
  const b=req.body;
  if(!b.full_name||!b.phone||!b.city)return res.status(400).json({error:"Nom, téléphone et ville obligatoires."});
  const {rows}=await query(`INSERT INTO technicians(full_name,company,phone,city,latitude,longitude,specialties,is_available,verified)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [b.full_name,b.company||null,b.phone,b.city,b.latitude??null,b.longitude??null,Array.isArray(b.specialties)?b.specialties:["Maintenance"],b.is_available!==false,b.verified===true]);
  await audit(req.admin.id,"create","technician",rows[0].id,{name:b.full_name});
  res.status(201).json(rows[0]);
}));
app.patch("/api/admin/technicians/:id", auth, asyncRoute(async (req,res) => {
  const b=req.body;
  const {rows}=await query(`UPDATE technicians SET
    full_name=COALESCE($1,full_name),company=COALESCE($2,company),phone=COALESCE($3,phone),city=COALESCE($4,city),
    is_available=COALESCE($5,is_available),verified=COALESCE($6,verified),rating=COALESCE($7,rating)
    WHERE id=$8 RETURNING *`,
    [b.full_name??null,b.company??null,b.phone??null,b.city??null,
      typeof b.is_available==="boolean"?b.is_available:null,typeof b.verified==="boolean"?b.verified:null,
      b.rating!==undefined?Number(b.rating):null,req.params.id]);
  if(!rows[0])return res.status(404).json({error:"Technicien introuvable."});
  await audit(req.admin.id,"update","technician",Number(req.params.id),{});
  res.json(rows[0]);
}));
app.delete("/api/admin/technicians/:id", auth, asyncRoute(async (req,res) => {
  const used=await query("SELECT 1 FROM offers WHERE technician_id=$1 LIMIT 1",[req.params.id]);
  if(used.rowCount)return res.status(409).json({error:"Ce technicien possède un historique de devis. Désactivez-le plutôt que de le supprimer."});
  const {rowCount}=await query("DELETE FROM technicians WHERE id=$1",[req.params.id]);
  if(!rowCount)return res.status(404).json({error:"Technicien introuvable."});
  await audit(req.admin.id,"delete","technician",Number(req.params.id),{});
  res.json({message:"Technicien supprimé."});
}));
app.get("/api/admin/clients", auth, asyncRoute(async (_req,res) => {
  const {rows}=await query(`SELECT requester_name,phone,COUNT(*)::int requests_count,
    MAX(created_at) last_request,COUNT(*) FILTER(WHERE status='completed')::int completed
    FROM service_requests GROUP BY requester_name,phone ORDER BY last_request DESC`);
  res.json(rows);
}));
app.get("/api/admin/audit", auth, asyncRoute(async (_req,res) => {
  const {rows}=await query(`SELECT a.*,u.full_name admin_name FROM audit_logs a
    LEFT JOIN admin_users u ON u.id=a.admin_id ORDER BY a.created_at DESC LIMIT 50`);
  res.json(rows);
}));

app.get("*",(_req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:"Erreur serveur. Vérifiez les journaux."});});
const PORT=process.env.PORT||3000;
async function start(){
  try {
    await query("SELECT 1");
    // Migration is explicit: run database/v2_migration.sql before first launch.
    await ensureAdmin();
    app.listen(PORT,()=>console.log(`AscenDZ V2 : http://localhost:${PORT}`));
  } catch(e) {
    console.error("Démarrage impossible :",e.message);
    process.exit(1);
  }
}
start();
