/**
 * Recognizes a request to stop texts. The keywords are the ones named in
 * 47 CFR 64.1200(a)(10) plus Twilio's STOPALL. They count only when they are
 * the whole message, so "cancel my pickup?" and "end of the driveway" stay
 * ordinary messages. The phrases below are common ways of asking in a sentence.
 */

export const optOutKeywords = ["stop", "stopall", "stop all", "quit", "end", "revoke", "opt out", "optout", "cancel", "unsubscribe"];

/** Lower case words separated by single spaces. Apostrophes vanish and other punctuation becomes a space. */
export function optOutWords(body: string): string {
  return body
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const polite = "(?:please|pls|plz|kindly|just)";
const ending = "(?:please|pls|plz|now|right now|immediately|asap|thanks|thank you|thx|ty)";
const me = "(?:me|us|this number|my number|my phone|this phone)";
const some = "(?:(?:any|anymore|any more|more|all|all of|of|these|those|this|the|your|my|further|unwanted|spam|promotional|marketing|automated) )*";
const texts = "(?:texts|text messages|text message|text alerts|text notifications|text updates|sms|sms messages|sms alerts|sms notifications|messages|msgs|txts)";
const list = "(?:(?:your|ur|this|that|the|these|those|all|all of your|all your|any) )?(?:(?:text|texts|texting|sms|message|messages|messaging|contact|mailing|distribution|marketing|call|calling|phone) )?(?:lists?|texts|text messages|messages|sms|notifications|alerts|database|system)";
const wish = "(?:i |we )?(?:want|wanna|wish|need|would like|id like|wed like|am trying|im trying)(?: to)?";

// The whole message, with polite words around it. "please cancel" is left out on purpose.
const wholeMessage = [
  new RegExp(`^(?:${polite} )*(?:stop(?: stop)*(?: it| this| that| all)?|stopall|stop all|unsubscribe|revoke|opt ?out)(?: ${ending})*$`),
  new RegExp(`^(?:(?:sorry|hey|hi|hello) )*(?:you have |youve got |you got |this is )?(?:the |a )?wrong number(?: ${ending})*$`),
];

// Found anywhere in a sentence.
const phrases = [
  // stop texting me, quit messaging this number
  `(?:stop|quit|cease) (?:texting|txting|messaging|msging|contacting|smsing|spamming|harassing)(?: ${me})?`,
  // stop sending me texts
  `(?:stop|quit|cease|discontinue) (?:sending|texting)(?: ${me})? ${some}${texts}`,
  `(?:stop|quit|cease) sending ${me}(?: (?:these|those|them|this|stuff))?`,
  // stop these texts, turn off text alerts
  `(?:stop|end|cancel|discontinue|turn off|disable|shut off|block) ${some}(?:texts|text messages|text alerts|text notifications|text updates|sms|sms messages|sms alerts|sms notifications)`,
  `(?:stop|end|discontinue) (?:all |these |those |all these |all of these |your |the )?(?:messages|msgs)`,
  // don't text me
  `(?:dont|do not|never|dont ever|do not ever|never ever) (?:text|txt|message|msg|contact|sms)(?: ${me})`,
  `(?:dont|do not|never) send(?: ${me})? ${some}${texts}`,
  // I don't want any more texts
  `(?:dont|do not|no longer) (?:want|wish)(?: to)?(?: (?:receive|get|be sent|be getting|be receiving))? ${some}${texts}`,
  `(?:dont|do not|no longer) (?:want|wish) to be (?:texted|messaged|contacted)`,
  `(?:want|wish|need|would like|id like) to stop (?:receiving|getting) ${some}${texts}`,
  `no more ${some}${texts}`,
  // remove me, take me off your list
  `(?:remove|delete) (?:me|us|my number|my phone number|this number)(?: from ${list})?`,
  `(?:take|get) (?:me|us|my number|my phone number|this number) off(?: of)?(?: ${list})?`,
  // unsubscribe me, I want to opt out
  `(?:i |we )?unsubscribe(?: (?:me|us|my number|this number))?(?: from (?:${list}|this|these|those|everything|all))?`,
  `opt (?:me|us|my number|this number) out(?: of ${list})?`,
  `(?:${wish}|i|we|how (?:do|can) i|can i|may i) opt ?out(?: of ${list})?`,
  `opt ?out of ${list}`,
  `(?:i |we )?(?:hereby )?revoke (?:my |our |all |any )?(?:consent|permission|authorization|opt ?in)`,
  `(?:i |we )?withdraw (?:my |our )?(?:consent|permission)`,
  `leave (?:me|us) alone`,
].map((source) => new RegExp(`(?:^| )(?:${source})(?= |$)`, "g"));

// "don't stop texting me", "I don't want to unsubscribe"
const negated = /(?:^| )(?:dont|do not|never|not|didnt|did not|wont|cant|cannot|shouldnt)(?: (?:want|wish|mean|need|intend|trying|going)(?: you)?)?(?: to)?(?: ever)? $/;
// "did the driver stop texting me", "I'll stop texting"
const aboutSomeoneElse = /(?:^| )(?:driver|he|she|they|customer|seller|i|we|ive|ill|did you|why)(?: (?:has|have|had|will|would|did|just|already|should|can|to|gonna))? $/;
// "don't text me until 5", "stop texting me about this job"
const limited = /^ (?:until|til|till|before|after|during|while|when|if|unless|between|so early|so late|this early|this late|too early|too late|at night|in the morning|today|tonight|tomorrow|for (?:now|a while|the next|today)|about (?:this|that|the|my) (?:job|pickup|pick up|delivery|order|request))(?: |$)/;
// What may follow a phrase that names no object, such as "stop texting" or "remove me".
const openEnd = new RegExp(`^(?: (?:${ending}|again|anymore|any more|ever|at all|already|ok|okay|and|i|im|you|yall|guys|forever|permanently|completely)(?: |$)|$)`);
const needsEnd = /(?:texting|txting|messaging|msging|contacting|smsing|spamming|harassing|(?:remove|delete) (?:me|us|my number|my phone number|this number)|off(?: of)?|opt ?out|unsubscribe)$/;

function clauseAsksToStop(clause: string): boolean {
  for (const phrase of phrases) {
    for (const match of clause.matchAll(phrase)) {
      const found = match[0].trim();
      const before = clause.slice(0, match.index + (match[0].length - found.length));
      const after = clause.slice(match.index + match[0].length);
      if (negated.test(before)) continue;
      if (!/^(?:dont|do not|never|no |want|wanna|wish|need|would|id |wed |am |im |i |we |can i|may i|how )/.test(found) && aboutSomeoneElse.test(before)) continue;
      if (limited.test(after)) continue;
      if (needsEnd.test(found) && !openEnd.test(after)) continue;
      return true;
    }
  }
  return false;
}

export function isOptOutRequest(body: string): boolean {
  const words = optOutWords(body);
  if (!words) return false;
  if (optOutKeywords.includes(words)) return true;
  if (wholeMessage.some((pattern) => pattern.test(words))) return true;
  // Each sentence or comma-separated part is read on its own.
  return body
    .split(/[.!?;,\n]+/)
    .map(optOutWords)
    .some((clause) => clause !== "" && clauseAsksToStop(clause));
}
