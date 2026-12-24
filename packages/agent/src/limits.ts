/**
 * What the goal itself rules out or limits (ADR-020). A small model drops "do not publish" as soon
 * as the page shows a "Publish" button, so these words are read by plain code.
 */

/** Ways to say one thing: in a goal, and on the button that does it. */
const DEEDS: readonly { goal: string; label: RegExp }[] = [
  {
    goal: 'publish|post(?:ing)?|share|publi(?:e|es|er|ez|car|ques|care|cation)|poste[rz]?|partage[rz]?|mettre en ligne|veröffentlichen|pubblicare|postar',
    label:
      /^(publish|post|share|publier|poster|partager|mettre en ligne|publicar|compartir|veröffentlichen|posten|teilen|pubblica|condividi|postar|compartilhar)\b/i,
  },
  {
    goal: 'send|envo(?:ie|ies|yer|yez)|enviar|envíes|senden|abschicken|inviare',
    label: /^(send|envoyer|enviar|senden|abschicken|invia)\b/i,
  },
  {
    goal: 'submit|validate|valide[rz]?|soumet(?:s|tre|tez)|confirm(?:e|er|ez)?|absenden|confermare',
    label:
      /^(submit|confirm|valider|soumettre|confirmer|confirmar|absenden|bestätigen|conferma)\b/i,
  },
  {
    goal: 'buy|pay|order|purchase|check ?out|ach[eè]t(?:e|es|er|ez)|pa(?:ie|ies|yer|yez)|command(?:e|es|er|ez)|comprar|compres|pagar|kaufen|bestellen|comprare',
    label:
      /^(buy|pay|order|purchase|check ?out|place order|acheter|payer|commander|comprar|pagar|kaufen|bestellen|acquista|paga)\b/i,
  },
  {
    goal: 'delete|remove|erase|supprime[rz]?|efface[rz]?|eliminar|borrar|löschen|eliminare',
    label: /^(delete|remove|erase|supprimer|effacer|eliminar|borrar|löschen|elimina)\b/i,
  },
];

const NOT =
  "\\b(?:do not|don't|dont|not|never|without|ne|sans|no|sin|nicht|ohne|non|senza|não|sem)\\b";
/** "Do not forget to publish" asks for it. */
const BUT = '(?!.{0,20}\\b(?:forget|fail|hesitate|oubli|hésit|olvid|vergiss|dimentic|esqueç))';

const FORBIDS = DEEDS.map(({ goal, label }) => ({
  said: new RegExp(`${NOT}${BUT}[^.,;!?]{0,25}?\\b(?:${goal})(?!\\p{L})`, 'iu'),
  label,
}));

/** Whether the goal says not to do what this button does. */
export function goalForbids(goal: string, target: { role: string; name: string }): boolean {
  // A link to "Posts" or a long title is something to read, not a button that acts.
  if (target.role === 'link' || target.name.length > 40) return false;
  const text = goal.replace(/[\u2018\u2019]/g, "'");
  const name = target.name.replace(/^[^\p{L}]+/u, '');
  return FORBIDS.some(({ said, label }) => label.test(name) && said.test(text));
}

/** Whether the goal rules out sending, publishing, buying or deleting, whatever the button. */
export function goalHoldsBack(goal: string): boolean {
  const text = goal.replace(/[\u2018\u2019]/g, "'");
  return FORBIDS.some(({ said }) => said.test(text));
}

const ONE_FILE =
  /\b(one|a|an|single|un|une|una|uno|ein|eine|einen|um|uma)\s+(?:[\p{L}.]+\s+){0,2}?(gif|file|image|photo|picture|video|document|pdf|fichier|vidéo|bild|datei|foto|imagen|archivo|immagine|arquivo)(?![\p{L}])(?!\s+(folder|dossier|ordner))|\bone of\b|\b(un|une) (des|de ces|de mes)\b/iu;

/** Whether the goal is about a single file ("upload one gif of the folder"). */
export function goalWantsOneFile(goal: string): boolean {
  return ONE_FILE.test(goal);
}

/** Whether the goal is to give files to a site. */
export function goalUploads(goal: string): boolean {
  return /\b(upload|téléverse\w*|importe[rz]?|hochladen|subir|sube|carica(re)?)(?![\p{L}])/iu.test(
    goal,
  );
}
