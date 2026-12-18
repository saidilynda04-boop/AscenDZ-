// Aide de classement préliminaire. Ce module ne réalise aucun diagnostic technique.
function suggestCategory(description = "") {
  const s = String(description).toLowerCase();
  if (/porte|door|bloqu/.test(s)) return "Porte / mécanisme";
  if (/bruit|vibr|secousse/.test(s)) return "Bruit / vibration";
  if (/étage|arret|arrêt|monte|descend/.test(s)) return "Déplacement / arrêt";
  if (/écran|code|afficheur|erreur/.test(s)) return "Code erreur / commande";
  return "Diagnostic requis";
}
function createPreliminaryGuidance(description) {
  return { category: suggestCategory(description),
    message: "Classement indicatif uniquement. Toute intervention doit être réalisée par un professionnel qualifié.",
    requiresProfessional: true };
}
module.exports = { suggestCategory, createPreliminaryGuidance };
