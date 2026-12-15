#!/usr/bin/env node
/**
 * Génère un index.js corrigé pour le contexte des publicités WhatsApp.
 * À lancer dans une copie du projet contenant le fichier index.js actuel :
 *   node corriger-index-publicites.js
 *
 * Le script télécharge la version main du dépôt, crée une sauvegarde,
 * applique des modifications contrôlées et écrit index.js.
 */
const fs = require("fs");
const https = require("https");
const path = require("path");

const SOURCE_URL = "https://raw.githubusercontent.com/ouatt-ui/whatsapp-webhook/d0219e4c5d9297b568c8e5b3d861287777741e11/index.js";
const TARGET = path.resolve(process.cwd(), "index.js");
const BACKUP = path.resolve(process.cwd(), "index.js.backup-publicites");

function download(url) {
  return new Promise((resolve, reject) => {
    https.get(url, response => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        return resolve(download(response.headers.location));
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error("Téléchargement GitHub impossible (HTTP " + response.statusCode + ")."));
      }
      let data = "";
      response.setEncoding("utf8");
      response.on("data", chunk => data += chunk);
      response.on("end", () => resolve(data));
    }).on("error", reject);
  });
}

function replaceOnce(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) {
    throw new Error("Modification annulée : repère « " + label + " » trouvé " + count + " fois (1 attendu).");
  }
  return source.replace(before, after);
}

function sanitizeReferral(referral) {
  if (!referral || typeof referral !== "object") return null;
  const pick = value => typeof value === "string" ? value.slice(0, 4000) : null;
  return {
    source_type: pick(referral.source_type),
    source_id: pick(referral.source_id),
    source_url: pick(referral.source_url),
    headline: pick(referral.headline),
    body: pick(referral.body),
    media_type: pick(referral.media_type),
    image_url: pick(referral.image_url),
    video_url: pick(referral.video_url),
    thumbnail_url: pick(referral.thumbnail_url)
  };
}

async function main() {
  if (!fs.existsSync(TARGET)) {
    throw new Error("index.js introuvable. Place ce script dans le dossier du projet whatsapp-webhook.");
  }

  console.log("Téléchargement de index.js depuis la branche main…");
  let code = await download(SOURCE_URL);
  const originalLength = code.length;

  // Table séparée : aucune colonne existante de prospects n'est écrasée.
  code = replaceOnce(
    code,
    '  await pool.query(`CREATE TABLE IF NOT EXISTS notes_commerciales(',
    `  await pool.query(\`CREATE TABLE IF NOT EXISTS prospect_ad_context(
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    prospect_id INT NOT NULL UNIQUE,
    referral_json JSON NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ad_context_prospect FOREIGN KEY(prospect_id) REFERENCES prospects(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4\`);
  await pool.query(\`CREATE TABLE IF NOT EXISTS notes_commerciales(`,
    "création de la table de contexte publicitaire"
  );

  // Rechargement du contexte publicitaire depuis MySQL Aiven.
  code = replaceOnce(
    code,
    '  const x=p[0]; const[m]=await pool.query("SELECT direction,message,message_type,created_at FROM messages WHERE prospect_id=? ORDER BY id ASC LIMIT 100",[x.id]);',
    '  const x=p[0]; const[m]=await pool.query("SELECT direction,message,message_type,created_at FROM messages WHERE prospect_id=? ORDER BY id ASC LIMIT 100",[x.id]);\n  const [adRows]=await pool.query("SELECT referral_json FROM prospect_ad_context WHERE prospect_id=? LIMIT 1",[x.id]);\n  let adContext=null; try { adContext=adRows.length ? (typeof adRows[0].referral_json==="string" ? JSON.parse(adRows[0].referral_json) : adRows[0].referral_json) : null; } catch(_) { adContext=null; }',
    "lecture du contexte publicitaire"
  );
  code = replaceOnce(
    code,
    '  commercialStatus:x.statut||"Nouveau",',
    '  commercialStatus:x.statut||"Nouveau",\n  adContext,',
    "restauration du contexte dans la session"
  );

  // Sauvegarde non destructive du referral reçu dans le webhook.
  code = replaceOnce(
    code,
    'async function getProspectId(phone){',
    `function sanitizeReferral(referral){
  if(!referral || typeof referral !== "object") return null;
  const pick=value=>typeof value==="string"?value.slice(0,4000):null;
  return {
    source_type:pick(referral.source_type),
    source_id:pick(referral.source_id),
    source_url:pick(referral.source_url),
    headline:pick(referral.headline),
    body:pick(referral.body),
    media_type:pick(referral.media_type),
    image_url:pick(referral.image_url),
    video_url:pick(referral.video_url),
    thumbnail_url:pick(referral.thumbnail_url)
  };
}
async function saveAdContext(phone, referral){
  if(!dbReady || !pool || !phone || !referral) return;
  const safe = sanitizeReferral(referral);
  if(!safe || !Object.values(safe).some(Boolean)) return;
  try{
    const prospectId=await getProspectId(phone);
    if(!prospectId) return;
    await pool.query(
      \`INSERT INTO prospect_ad_context(prospect_id,referral_json) VALUES(?,?)
       ON DUPLICATE KEY UPDATE referral_json=VALUES(referral_json),updated_at=CURRENT_TIMESTAMP\`,
      [prospectId,JSON.stringify(safe)]
    );
  }catch(error){
    console.error("⚠️ CONTEXTE PUBLICITAIRE MYSQL :",error.message);
  }
}
async function getProspectId(phone){`,
    "fonction de sauvegarde du contexte publicitaire"
  );

  // Le contexte de l'annonce est joint à la session avant toute réponse.
  code = replaceOnce(
    code,
    'async function processMessage(from,name,text,waId=null,type="text"){\n const s=await getSession(from,name),msg=String(text||"").trim();await addHistory(s,"entrant",msg,waId,type);',
    'async function processMessage(from,name,text,waId=null,type="text",referral=null){\n const s=await getSession(from,name),msg=String(text||"").trim();\n if(referral){ s.adContext=sanitizeReferral(referral); await saveAdContext(from,referral); }\n await addHistory(s,"entrant",msg,waId,type);',
    "transmission du referral à processMessage"
  );

  // Le second bloc est la définition active (la première est redéfinie plus bas).
  code = replaceOnce(
    code,
    '    delai: session.delay || null,\n    historique\n  };',
    '    delai: session.delay || null,\n    contexte_publicitaire: session.adContext || null,\n    historique\n  };',
    "ajout de la publicité au contexte Gemini"
  );
  // Consignes explicites : répondre sur l'annonce, sans inventer les éléments absents.
  const rulesAnchor = '- Réponds à la question en tenant compte de l\'historique et du contexte du prospect.\n';
  code = replaceOnce(
    code,
    rulesAnchor,
    rulesAnchor +
    '- Si un contexte_publicitaire est présent, commence par identifier le produit/service annoncé à partir de son titre et de son texte.\n' +
    '- Réponds à la question classique en te référant à cette publicité précise, pas à une offre différente.\n' +
    '- Utilise uniquement les informations publicitaires effectivement reçues (titre, texte, URL et type de média). Si le contenu de l’image/vidéo n’est pas fourni, ne prétends pas l’avoir analysé visuellement.\n' +
    '- Si la publicité ne donne pas le prix, les caractéristiques ou les conditions demandés, précise que l’équipe doit les confirmer.\n',
    "règles de réponse contextualisée"
  );

  // Le webhook Meta transmet les métadonnées referral avec le message.
  code = replaceOnce(
    code,
    'const from=m.from,c=contacts.find(x=>x.wa_id===from)||contacts[0]||{},name=c?.profile?.name||"";',
    'const from=m.from,c=contacts.find(x=>x.wa_id===from)||contacts[0]||{},name=c?.profile?.name||"",referral=m.referral||null;',
    "lecture du referral WhatsApp"
  );
  code = replaceOnce(
    code,
    'const r=await processMessage(from,name,t,m.id||null,type);',
    'const r=await processMessage(from,name,t,m.id||null,type,referral);',
    "transmission du referral depuis le webhook"
  );

  // Vérification simple avant de remplacer le fichier de travail.
  const checks = [
    ["table de contexte", "CREATE TABLE IF NOT EXISTS prospect_ad_context"],
    ["sauvegarde MySQL", "async function saveAdContext"],
    ["lecture du referral Meta", "referral=m.referral||null"],
    ["contexte Gemini", "contexte_publicitaire: session.adContext || null"]
  ];
  for (const [label, needle] of checks) {
    if (!code.includes(needle)) throw new Error("Vérification échouée : " + label);
  }

  fs.copyFileSync(TARGET, BACKUP);
  fs.writeFileSync(TARGET, code, "utf8");
  console.log("✅ index.js corrigé.");
  console.log("Sauvegarde de l'ancien fichier : " + BACKUP);
  console.log("Taille source téléchargée : " + originalLength + " caractères.");
  console.log("Le contexte publicitaire est conservé dans la table prospect_ad_context de la base MySQL Aiven.");
  console.log("IMPORTANT : les métadonnées referral ne contiennent pas toujours l'image réelle de l'annonce ; l'analyse visuelle nécessite que le média soit effectivement accessible.");
}

main().catch(error => {
  console.error("❌ Aucune modification appliquée :", error.message);
  process.exitCode = 1;
});
