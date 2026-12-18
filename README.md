# AscenDZ V2 — Administration Web

Version 2 met l'accent sur l'administration d'une plateforme de services d'ascenseurs.

## Modules livrés
- Connexion administrateur par e-mail / mot de passe (JWT, mot de passe haché bcrypt).
- Tableau de bord : volumes, statuts, techniciens et activité mensuelle.
- Gestion des demandes : recherche, filtres, détail et mise à jour du statut.
- Gestion des techniciens : ajout, disponibilité et statut de vérification.
- Base clients calculée à partir des demandes.
- Analyses synthétiques, export CSV et journal d'activité.
- Interface responsive desktop / tablette / mobile.
- Le prototype mobile Expo de la V1 est conservé dans `mobile/`.

## Prérequis
- Node.js 20+
- PostgreSQL 14+
- Base de données `ascendz`

## Installation
1. Décompresser l'archive.
2. Depuis le dossier `AscenDZ_V2`, exécuter `npm install`.
3. Créer la base PostgreSQL `ascendz`.
4. Si vous partez de zéro, exécuter d'abord `database/schema_v1.sql` (voir note ci-dessous) puis `database/v2_migration.sql`.
5. Copier `.env.example` vers `.env` et renseigner les paramètres.
6. Définir un mot de passe administrateur d'au moins 12 caractères et un JWT_SECRET aléatoire d'au moins 32 caractères.
7. Lancer `npm run dev`, puis ouvrir `http://localhost:3000`.

## Important : schéma initial
Si vous avez déjà installé la V1, votre base contient déjà les tables. Exécutez uniquement :
`psql -d ascendz -f database/v2_migration.sql`

Si vous démarrez une base vide, utilisez le fichier `database/schema_v1.sql`, puis la migration V2.

## Premier compte administrateur
Au premier démarrage, si `ADMIN_EMAIL` et `ADMIN_PASSWORD` sont définis, le serveur crée le compte initial s'il n'existe pas déjà. Il ne réinitialise pas le mot de passe d'un compte existant.
Connexion avec les identifiants configurés dans `.env`.

## Import GitHub
```bash
git init
git add .
git commit -m "AscenDZ V2 - administration web"
git branch -M main
git remote add origin https://github.com/VOTRE-COMPTE/ascendz.git
git push -u origin main
```

## Déploiement
Pour un déploiement public, héberger Node.js et PostgreSQL (par exemple Render, Railway ou un VPS), configurer les variables d'environnement et activer HTTPS. Ajouter `CORS_ORIGIN` si le front-end et l'API sont hébergés sur des domaines distincts.

## Limites à traiter avant commercialisation
Cette V2 est un MVP technique : authentification administrateur uniquement, pas encore de comptes clients/techniciens, pas de notifications, paiement, upload sécurisé de pièces jointes, cartographie, multi-tenant, sauvegardes automatiques ni politique de rétention. Le contrôle de vérification des techniciens reste manuel. Le classement IA est indicatif et ne constitue jamais un diagnostic de sécurité. Prévoir audit de sécurité, tests, sauvegardes, conformité juridique et protection des données personnelles avant mise en production.
