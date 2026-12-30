// Bot Discord : un bocal à mots doux pour deux.
// Tourne sur Cloudflare Workers. Secret à définir : DISCORD_TOKEN.

import bocal0 from "./bocal0.png";
import bocal1 from "./bocal1.png";
import bocal2 from "./bocal2.png";
import bocal3 from "./bocal3.png";

const IMAGES = [bocal0, bocal1, bocal2, bocal3];
const ROSE = 0xf48fb1;
const LAVANDE = 0xc5b3f6;
const PERMISSIONS = "84992"; // voir le salon, écrire, liens, historique
const PRIVE = 64; // visible seulement par la personne qui a cliqué
const CARTE = 32768; // format « Components V2 »

// ------------------------------------------------------------ Base de données

let tablesPretes = false;

async function preparerTables(env) {
  if (tablesPretes) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS reglages (cle TEXT PRIMARY KEY, valeur TEXT)"),
    env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS bocaux (serveur TEXT PRIMARY KEY, salon TEXT, message TEXT)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, serveur TEXT, auteur TEXT, texte TEXT,
      ecrit_le INTEGER, lu_par TEXT, lu_le INTEGER)`),
  ]);
  tablesPretes = true;
}

const premier = (env, sql, ...v) => env.DB.prepare(sql).bind(...v).first();
const executer = (env, sql, ...v) => env.DB.prepare(sql).bind(...v).run();
const tous = async (env, sql, ...v) => (await env.DB.prepare(sql).bind(...v).all()).results;
const maintenant = () => Math.floor(Date.now() / 1000);

// ------------------------------------------------------------ Discord

class ErreurDiscord extends Error {
  constructor(statut, detail) {
    super(`discord ${statut} ${detail}`);
    this.statut = statut;
  }
}

async function discord(env, methode, chemin, corps) {
  for (let essai = 0; ; essai++) {
    const rep = await fetch(`https://discord.com/api/v10${chemin}`, {
      method: methode,
      headers: {
        Authorization: `Bot ${env.DISCORD_TOKEN.trim()}`,
        "User-Agent": "DiscordBot (https://workers.cloudflare.com, 1.0)",
        ...(corps ? { "Content-Type": "application/json" } : {}),
      },
      body: corps ? JSON.stringify(corps) : undefined,
    });
    if (rep.status === 429 && essai < 3) {
      const attente = Number(rep.headers.get("Retry-After")) || 1;
      if (attente <= 5) {
        await new Promise((fin) => setTimeout(fin, attente * 1000));
        continue;
      }
    }
    if (!rep.ok) throw new ErreurDiscord(rep.status, (await rep.text()).slice(0, 300));
    return rep.status === 204 ? null : rep.json();
  }
}

async function supprimerMessage(env, salon, message) {
  try {
    await discord(env, "DELETE", `/channels/${salon}/messages/${message}`);
  } catch (e) {
    if (e.statut !== 404) throw e;
  }
}

// ------------------------------------------------------------ Affichage

const texte = (content) => ({ type: 10, content });
const trait = () => ({ type: 14, divider: true, spacing: 1 });
const ligne = (...components) => ({ type: 1, components });
const cadre = (accent_color, ...components) => ({ type: 17, accent_color, components });
const carte = (...components) => ({ flags: CARTE, components, allowed_mentions: { parse: [] } });
const bouton = (custom_id, style, label, emoji, disabled = false) => ({
  type: 2, custom_id, style, disabled, ...(label && { label }), emoji: { name: emoji },
});

const json = (corps, status = 200) => Response.json(corps, { status });
const enPrive = (...components) =>
  json({ type: 4, data: { ...carte(...components), flags: CARTE | PRIVE } });
const dire = (contenu) => enPrive(texte(contenu));
const remplacer = (...components) => json({ type: 7, data: carte(...components) });

/** Met le mot en citation, en gardant ses retours à la ligne. */
const citer = (mot) => mot.split("\n").map((l) => `> ${l}`).join("\n");

/** Image du bocal : vide, un peu rempli, à moitié, plein. */
export const niveau = (nombre) => (nombre === 0 ? 0 : nombre < 5 ? 1 : nombre < 12 ? 2 : 3);

async function carteBocal(env, serveur, origine) {
  const auteurs = await tous(env,
    `SELECT auteur, COUNT(*) AS n FROM mots WHERE serveur=? AND lu_par IS NULL
     GROUP BY auteur ORDER BY MIN(id) LIMIT 5`, serveur);
  const total = auteurs.reduce((somme, a) => somme + a.n, 0);
  const etat = total === 0
    ? "*Le bocal est vide pour l'instant… glisse le premier mot* 🤍"
    : `### 💌 ${total} mot${total > 1 ? "s" : ""} à découvrir\n` +
      auteurs.map((a) => `-# <@${a.auteur}> en a caché ${a.n}`).join("\n");
  return carte(cadre(ROSE,
    texte("# 🫙 Le bocal à mots doux\nÉcris des petits mots en cachette. " +
      "Et le jour où ça va pas, viens en piocher un."),
    {
      type: 12,
      items: [{
        media: { url: `${origine}/bocal${niveau(total)}.png` },
        description: "Un bocal en verre rempli de lettres et de cœurs",
      }],
    },
    texte(etat),
    trait(),
    ligne(
      bouton("piocher", 3, "J'ai besoin d'un mot doux", "🫶"),
      bouton("ecrire", 1, "Glisser un mot", "✍️")),
    ligne(
      bouton("relire:0", 2, "Relire mes mots reçus", "📖"),
      bouton("caches:0", 2, "Mes mots cachés", "🤫"))));
}

async function actualiserBocal(env, serveur, origine) {
  const bocal = await premier(env, "SELECT * FROM bocaux WHERE serveur=?", serveur);
  if (!bocal) return;
  await discord(env, "PATCH", `/channels/${bocal.salon}/messages/${bocal.message}`,
    await carteBocal(env, serveur, origine));
}

/** Pages privées : les mots reçus (relire) ou ses mots pas encore piochés (caches). */
async function page(env, i, liste, demande) {
  const moi = i.member.user.id;
  const condition = liste === "relire" ? "lu_par=?" : "auteur=? AND lu_par IS NULL";
  const { n } = await premier(env,
    `SELECT COUNT(*) AS n FROM mots WHERE serveur=? AND ${condition}`, i.guild_id, moi);
  if (!n) {
    return [texte(liste === "relire"
      ? "Tu n'as pas encore pioché de mot. Le bocal t'attend 🫙"
      : "Tu n'as aucun mot caché en ce moment. Glisses-en un ✍️")];
  }
  const p = Math.max(0, Math.min(Number(demande) || 0, n - 1));
  const mot = await premier(env,
    `SELECT * FROM mots WHERE serveur=? AND ${condition}
     ORDER BY ${liste === "relire" ? "lu_le DESC, id DESC" : "id DESC"} LIMIT 1 OFFSET ?`,
    i.guild_id, moi, p);
  const boutons = [
    bouton(`${liste}:${p - 1}:avant`, 2, null, "⬅️", p === 0),
    bouton(`${liste}:${p + 1}:apres`, 2, null, "➡️", p === n - 1),
  ];
  if (liste === "caches") boutons.push(bouton(`retirer:${mot.id}`, 4, "Retirer ce mot", "🗑️"));
  return [cadre(liste === "relire" ? ROSE : LAVANDE,
    texte(liste === "relire" ? "## 📖 Tes mots reçus" : "## 🤫 Tes mots cachés"),
    texte(citer(mot.texte)),
    texte(`-# ${liste === "relire" ? `De <@${mot.auteur}> · ` : ""}` +
      `écrit le <t:${mot.ecrit_le}:D> · ${p + 1}/${n}`),
    ligne(...boutons))];
}

// ------------------------------------------------------------ Réponses aux clics

function expliquer(e) {
  console.error(e);
  if (e.statut === 403) {
    return "Je n'ai pas le droit d'écrire ici. Vérifie mes permissions sur ce salon, puis réessaie.";
  }
  return "Oups, ça n'a pas marché. Réessaie dans un instant.";
}

async function installer(env, i, origine) {
  const ancien = await premier(env, "SELECT * FROM bocaux WHERE serveur=?", i.guild_id);
  const message = await discord(env, "POST", `/channels/${i.channel_id}/messages`,
    await carteBocal(env, i.guild_id, origine));
  await executer(env, "INSERT OR REPLACE INTO bocaux VALUES (?,?,?)",
    i.guild_id, i.channel_id, message.id);
  // Un seul bocal par serveur : le précédent est retiré, les mots sont gardés
  if (ancien) await supprimerMessage(env, ancien.salon, ancien.message);
}

async function repondre(i, env, ctx, origine) {
  if (i.type === 1) return json({ type: 1 });
  if (!i.guild_id) return dire("Je marche seulement sur un serveur.");
  const moi = i.member.user.id;
  const actualiser = () => ctx.waitUntil(
    actualiserBocal(env, i.guild_id, origine).catch((e) => console.error(e)));

  if (i.type === 2) {
    ctx.waitUntil((async () => {
      let resultat = "Le bocal est posé 🫙 Glisse vite le premier mot !";
      try {
        await installer(env, i, origine);
      } catch (e) {
        resultat = expliquer(e);
      }
      await discord(env, "PATCH", `/webhooks/${i.application_id}/${i.token}/messages/@original`,
        carte(texte(resultat)));
    })().catch((e) => console.error(e)));
    return json({ type: 5, data: { flags: PRIVE } });
  }

  const [action, cible, suite] = i.data.custom_id.split(":");
  switch (action) {
    case "ecrire": {
      if (i.type === 3) {
        return json({
          type: 9,
          data: {
            custom_id: "ecrire", title: "Glisser un mot doux",
            components: [{
              type: 18, label: "Ton petit mot", description: "Il restera secret jusqu'à ce qu'il soit pioché",
              component: {
                type: 4, custom_id: "mot", style: 2, max_length: 1000, required: true,
                placeholder: "Si tu lis ça, c'est que ta journée a été dure. Alors écoute…",
              },
            }],
          },
        });
      }
      const mot = (i.data.components[0].component?.value || "").trim();
      if (!mot) return dire("Ton mot est vide, réessaie.");
      await executer(env, "INSERT INTO mots (serveur, auteur, texte, ecrit_le) VALUES (?,?,?,?)",
        i.guild_id, moi, mot, maintenant());
      actualiser();
      return dire("C'est glissé dans le bocal 🤫💌");
    }

    case "piocher": {
      const mot = await premier(env,
        `UPDATE mots SET lu_par=?, lu_le=? WHERE id=(
           SELECT id FROM mots WHERE serveur=? AND auteur<>? AND lu_par IS NULL
           ORDER BY RANDOM() LIMIT 1) RETURNING *`,
        moi, maintenant(), i.guild_id, moi);
      if (!mot) {
        return dire("Il n'y a pas de nouveau mot pour toi en ce moment. " +
          "Tu peux relire ceux que tu as déjà avec 📖, ou aller lui parler directement 🤍");
      }
      actualiser();
      return enPrive(cadre(ROSE,
        texte("## 💌 Un petit mot pour toi"),
        texte(citer(mot.texte)),
        texte(`-# De <@${mot.auteur}> · écrit le <t:${mot.ecrit_le}:D>`),
        trait(),
        ligne(bouton(`merci:${mot.id}`, 2, "Lui dire que ça m'a fait du bien", "🤍"))));
    }

    case "merci": {
      const mot = await premier(env, "SELECT * FROM mots WHERE id=? AND serveur=? AND lu_par=?",
        Number(cible), i.guild_id, moi);
      if (!mot) return dire("Je ne retrouve plus ce mot.");
      // Message public, qui prévient la personne qui a écrit le mot
      return json({
        type: 4,
        data: {
          ...carte(cadre(ROSE, texte(
            `🤍 <@${mot.auteur}>, <@${moi}> a pioché un de tes mots, et ça lui a fait du bien.`))),
          allowed_mentions: { users: [mot.auteur] },
        },
      });
    }

    case "relire":
    case "caches": {
      const contenu = await page(env, i, action, cible);
      return suite ? remplacer(...contenu) : enPrive(...contenu);
    }

    case "retirer":
      await executer(env,
        "DELETE FROM mots WHERE id=? AND serveur=? AND auteur=? AND lu_par IS NULL",
        Number(cible), i.guild_id, moi);
      actualiser();
      return remplacer(texte("C'est retiré du bocal."));
  }
  return dire("Je ne connais pas ce bouton.");
}

// ------------------------------------------------------------ Sécurité

const octets = (hex) => new Uint8Array((hex.match(/../g) || []).map((o) => parseInt(o, 16)));
let clePublique;

/** Vérifie que la requête vient bien de Discord. */
async function vientDeDiscord(requete, corps, env) {
  const signature = requete.headers.get("X-Signature-Ed25519");
  const date = requete.headers.get("X-Signature-Timestamp");
  if (!signature || !date) return false;
  if (!clePublique) {
    const reglage = await premier(env, "SELECT valeur FROM reglages WHERE cle='cle_publique'");
    if (!reglage) return false;
    clePublique = await crypto.subtle.importKey(
      "raw", octets(reglage.valeur), { name: "Ed25519" }, false, ["verify"]);
  }
  try {
    return await crypto.subtle.verify({ name: "Ed25519" }, clePublique, octets(signature),
      new TextEncoder().encode(date + corps));
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ Page d'installation

const html = (contenu, status = 200) => new Response(`<!doctype html><html lang="fr">
<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Le bocal</title>
<style>body{font:18px/1.6 system-ui;max-width:34rem;margin:8vh auto;padding:0 1.2rem;background:#fff5f8;color:#4a2b38}
img{width:100%;border-radius:18px}button,.lien{display:inline-block;font:inherit;font-weight:600;background:#c2376a;color:#fff;border:0;border-radius:12px;padding:.6rem 1.2rem;cursor:pointer;text-decoration:none}</style>
<img src="/bocal2.png" alt=""><h1>Le bocal à mots doux</h1>${contenu}</html>`,
{ status, headers: { "Content-Type": "text/html; charset=utf-8" } });

async function activer(env, origine) {
  let appli;
  try {
    appli = await discord(env, "GET", "/applications/@me");
  } catch (e) {
    console.error(e);
    return html(e.statut === 401
      ? "<p>Discord refuse le token. Refais <b>Reset Token</b> et remplace le secret <code>DISCORD_TOKEN</code>.</p>"
      : "<p>Discord ne répond pas pour le moment. Réessaie dans une minute.</p>", 502);
  }
  await executer(env, "INSERT OR REPLACE INTO reglages VALUES ('cle_publique', ?)", appli.verify_key);
  clePublique = undefined;
  try {
    await discord(env, "PUT", `/applications/${appli.id}/commands`, [{
      name: "bocal", description: "Pose le bocal à mots doux dans ce salon",
      default_member_permissions: "32", contexts: [0],
    }]);
    await discord(env, "PATCH", "/applications/@me", {
      interactions_endpoint_url: `${origine}/interactions`,
    });
  } catch (e) {
    console.error(e);
    return html("<p>Discord n'a pas accepté l'adresse du bot. Attends une minute puis réessaie.</p>", 502);
  }
  const lien = `https://discord.com/oauth2/authorize?client_id=${appli.id}` +
    `&permissions=${PERMISSIONS}&scope=bot+applications.commands`;
  return html(`<p>✅ Le bocal est activé.</p><p><a class="lien" href="${lien}">Ajouter à mon serveur</a></p>
<p>Ensuite, tape <code>/bocal</code> dans le salon où tu veux le poser.</p>`);
}

export default {
  async fetch(requete, env, ctx) {
    const { pathname, origin } = new URL(requete.url);

    const dessin = pathname.match(/^\/bocal([0-3])\.png$/);
    if (dessin) {
      return new Response(IMAGES[dessin[1]], {
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
      });
    }

    if (pathname === "/interactions" && requete.method === "POST") {
      await preparerTables(env);
      const corps = await requete.text();
      if (!(await vientDeDiscord(requete, corps, env))) {
        return new Response("Signature invalide", { status: 401 });
      }
      try {
        return await repondre(JSON.parse(corps), env, ctx, origin);
      } catch (e) {
        return dire(expliquer(e));
      }
    }

    if (pathname !== "/") return new Response("Introuvable", { status: 404 });
    if (!env.DB) return html("<p>La base de données manque. Relance le déploiement sur Cloudflare.</p>", 500);
    if (!env.DISCORD_TOKEN) {
      return html("<p>Il manque le secret <b>DISCORD_TOKEN</b> sur Cloudflare. Ajoute-le, puis recharge cette page.</p>");
    }
    if (requete.method === "POST") {
      await preparerTables(env);
      return activer(env, origin);
    }
    return html('<p>Tout est prêt.</p><form method="post"><button>Activer le bocal</button></form>');
  },
};
