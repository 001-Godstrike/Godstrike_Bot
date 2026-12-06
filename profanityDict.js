/**
 * Comprehensive dictionary and detector for foul, abusive, bullying,
 * Nigerian/local slang, obfuscated, and abbreviated language.
 */

const PROFANITY_TERMS = [
    "fuck",
    "fucker",
    "fucking",
    "fucked",
    "fucks",
    "fuckface",
    "fuckhead",
    "fuckboy",
    "fuccboi",
    "motherfucker",
    "motherfucking",
    "shit",
    "shitty",
    "shithead",
    "shitface",
    "bullshit",
    "horseshit",
    "dipshit",
    "apeshit",
    "batshit",
    "bitch",
    "bitches",
    "bitching",
    "bitchy",
    "son of a bitch",
    "bastard",
    "bastards",
    "ass",
    "asshole",
    "assholes",
    "arsehole",
    "arseholes",
    "jackass",
    "dumbass",
    "fatass",
    "smartass",
    "badass",
    "asswipe",
    "asshat",
    "dick",
    "dicks",
    "dickhead",
    "dickface",
    "cock",
    "cocks",
    "cocksucker",
    "pussy",
    "pussies",
    "cunt",
    "cunts",
    "whore",
    "whores",
    "slut",
    "sluts",
    "slutty",
    "skank",
    "hoe",
    "hoes",
    "thot",
    "thots",
    "prick",
    "pricks",
    "twat",
    "twats",
    "wanker",
    "wankers",
    "bollocks",
    "bellend",
    "tosser",
    "douche",
    "douchebag",
    "scumbag",
    "scumbags",
    "cum",
    "cumshot",
    "jizz",
    "blowjob",
    "handjob",
    "rimjob",
    "porn",
    "porno",
    "dildo",
    "masturbate",
    "masturbation",
    "screw you",
    "fuck you",
    "fuck off",
    "fuck up",
    "shut the fuck up",
    "piece of shit",
    "eat shit",
    "go to hell",
    "go fuck yourself",
    "suck my dick",
    "suck a dick",
    "kiss my ass",
];

const HATE_AND_SLUR_TERMS = [
    "nigger",
    "niggers",
    "nigga",
    "niggas",
    "faggot",
    "faggots",
    "fag",
    "fags",
    "dyke",
    "tranny",
    "retard",
    "retards",
    "retarded",
    "spastic",
    "cripple",
    "chink",
    "kike",
    "spic",
    "wetback",
    "raghead",
    "towelhead",
    "paki",
    "coon",
    "subhuman",
    "inbred",
];

const BULLYING_AND_ABUSE_TERMS = [
    "idiot",
    "idiots",
    "idiotic",
    "moron",
    "morons",
    "moronic",
    "imbecile",
    "imbeciles",
    "stupid",
    "dumb",
    "dumbo",
    "dummy",
    "fool",
    "fools",
    "foolish",
    "dimwit",
    "nitwit",
    "numbskull",
    "blockhead",
    "knucklehead",
    "airhead",
    "bonehead",
    "braindead",
    "brainless",
    "clown",
    "losers",
    "loser",
    "pathetic",
    "worthless",
    "useless",
    "good for nothing",
    "waste of space",
    "waste of oxygen",
    "waste of life",
    "nobody likes you",
    "nobody loves you",
    "nobody cares about you",
    "everyone hates you",
    "kill yourself",
    "go kill yourself",
    "go die",
    "drop dead",
    "end your life",
    "hang yourself",
    "drink bleach",
    "you are ugly",
    "youre ugly",
    "you are stupid",
    "youre stupid",
    "you are dumb",
    "youre dumb",
    "you are trash",
    "youre trash",
    "piece of trash",
    "human garbage",
    "you are pathetic",
    "youre pathetic",
    "you are worthless",
    "youre worthless",
    "you are useless",
    "youre useless",
    "you are a joke",
    "youre a joke",
    "you suck",
    "fatso",
    "lardass",
    "pigface",
    "crybaby",
    "coward",
    "lowlife",
    "degenerate",
    "scum",
    "vermin",
    "parasite",
    "freak",
    "weirdo",
    "creep",
    "shut up",
    "get lost",
    "you disgust me",
    "ugly ass",
    "ugly af",
    "broke ass",
    "lame ass",
    "weakling",
    "sucker",
    "pussyboy",
    "cuck",
    "incel",
];

const ABBREVIATION_AND_BYPASS_TERMS = [
    "wtf",
    "wth",
    "stfu",
    "gtfo",
    "kys",
    "kms",
    "omfg",
    "idgaf",
    "dgaf",
    "gfy",
    "foad",
    "smd",
    "sybau",
    "mofo",
    "mf",
    "mfer",
    "mfers",
    "fck",
    "fuk",
    "fukk",
    "fk",
    "fkn",
    "fking",
    "fkin",
    "fvck",
    "phuck",
    "phuk",
    "fuc",
    "fuxk",
    "fxck",
    "bch",
    "btch",
    "biatch",
    "beatch",
    "betch",
    "sht",
    "shyt",
    "shite",
    "dck",
    "dik",
    "dikhead",
    "cnt",
    "azz",
    "ashole",
    "ahole",
    "twt",
    "wnkr",
    "prk",
    "slt",
    "whr",
    "rtard",
    "rtrd",
    "nigg",
    "ngg",
    "ngga",
    "fgt",
    "fggt",
    "pssy",
    "pusy",
    "bstrd",
    "dumass",
    "dumbfk",
    "fckoff",
    "fukoff",
    "fkoff",
    "fk u",
    "fck u",
    "fuk u",
    "f u",
    "tfy",
    "gpy",
    "ydm",
    "ur papa",
    "ur mama",
    "yr papa",
    "yr mama",
    "ur father",
    "ur mother",
];

const NIGERIAN_SLANG_TERMS = [
    "mumu",
    "ode",
    "olodo",
    "mugu",
    "mugun",
    "oloshi",
    "olosi",
    "ashawo",
    "olosho",
    "akwuna",
    "akwunakwuna",
    "werey",
    "weyrey",
    "weray",
    "ewu",
    "oponu",
    "dindinrin",
    "agbaya",
    "efulefu",
    "alakori",
    "oriburuku",
    "ori buruku",
    "omo ale",
    "omoale",
    "ekuke",
    "onye ara",
    "onyeara",
    "dan iska",
    "daniska",
    "dan banza",
    "danbanza",
    "uwaka",
    "uwar ka",
    "ubanka",
    "uban ka",
    "barawo",
    "thunder fire you",
    "thunder strike you",
    "god punish you",
    "your papa",
    "your mama",
    "your father",
    "your mother",
    "you dey mad",
    "you dey craze",
    "dey craze",
    "dey kolo",
    "you dey kolo",
    "you be mumu",
    "you be ode",
    "you be mugu",
    "you mad",
    "are you mad",
    "craze man",
    "crazeman",
    "mad man",
    "mad woman",
    "mad person",
    "yeye person",
    "yeye boy",
    "yeye girl",
    "yeye man",
    "yeye woman",
];

// Explicit wildcard/censored patterns such as f**k, sh*t, b*tch, s**t, a**hole
const WILDCARD_PATTERNS = [
    { label: "f**k", regex: /\bf[*@#x$!]+c?k(?:ing|ed|er|ers|s)?\b/i },
    { label: "f*ck", regex: /\bf[u*@#x]+[*@#x]+k(?:ing|ed|er|ers|s)?\b/i },
    { label: "sh*t", regex: /\bs[h*@#x]+[*@#x]+t(?:ty|s|head)?\b/i },
    { label: "s**t", regex: /\bs[*@#x]{2,}t(?:ty|s)?\b/i },
    { label: "b*tch", regex: /\bb[*@#x]+t?c?[*@#x]*h(?:es|ing|y)?\b/i },
    { label: "a**hole", regex: /\ba[*@#x$]{2,}h?o?l?e?s?\b/i },
    { label: "d*ck", regex: /\bd[*@#x]+c?k(?:head|s)?\b/i },
    { label: "c*nt", regex: /\bc[*@#x]+n+t+s?\b/i },
    { label: "p*ssy", regex: /\bp[*@#x]+s+s+y\b/i },
    { label: "n*gga", regex: /\bn[*@#x]+g+[*@#x]*[ae]r?s?\b/i },
    { label: "r*tard", regex: /\br[*@#x]+t+a+r+d(?:ed|s)?\b/i },
    { label: "wh*re", regex: /\bw+h+[*@#x]+r+e+s?\b/i },
    { label: "sl*t", regex: /\bs+l+[*@#x]+t+s?\b/i },
    { label: "st*u", regex: /\bs+t+[*@#x]+u\b/i },
];

const DEFAULT_TERMS = Array.from(
    new Set([
        ...PROFANITY_TERMS,
        ...HATE_AND_SLUR_TERMS,
        ...BULLYING_AND_ABUSE_TERMS,
        ...ABBREVIATION_AND_BYPASS_TERMS,
        ...NIGERIAN_SLANG_TERMS,
    ].map((t) => t.trim().toLowerCase()).filter(Boolean)),
);

const LEET_MAP = {
    "@": "a",
    "4": "a",
    "3": "e",
    "1": "i",
    "!": "i",
    "|": "i",
    "0": "o",
    "$": "s",
    "5": "s",
    "7": "t",
    "+": "t",
    "8": "b",
    "9": "g",
};

function stripInvisibleAndDiacritics(input) {
    return String(input || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
        .toLowerCase();
}

function decodeLeetspeak(str) {
    return str.replace(/[@431!|0$57+89]/g, (ch) => LEET_MAP[ch] || ch);
}

function collapseRuns(str, maxRun) {
    const re = new RegExp(`([a-z0-9])\\1{${maxRun},}`, "g");
    return str.replace(re, (_, ch) => ch.repeat(maxRun));
}

function joinPunctSeparatedLetters(str) {
    return str.replace(
        /(?<![a-z0-9])([a-z0-9])(?:[._\-*]+([a-z0-9])){2,}(?![a-z0-9])/gi,
        (match) => match.replace(/[._\-*]+/g, ""),
    );
}

function joinSpaceSeparatedLetters(str) {
    return str.replace(
        /(?<![a-z0-9])([a-z0-9])(?:[\s._\-*]+([a-z0-9])){2,}(?![a-z0-9])/gi,
        (match) => {
            const joined = match.replace(/[\s._\-*]+/g, "");
            if (/^[ia][a-z]{3,}$/i.test(joined)) {
                return `${joined[0]} ${joined.slice(1)}`;
            }
            return joined;
        },
    );
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeTermText(term) {
    return stripInvisibleAndDiacritics(term)
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function termToRegex(term) {
    const clean = normalizeTermText(term);
    if (!clean) return null;
    const pattern = clean
        .split(" ")
        .map((part) => escapeRegex(part))
        .join("\\s+");
    return new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, "i");
}

// Pre-compile built-in terms once at startup for fast per-message checks
const DEFAULT_TERM_ENTRIES = DEFAULT_TERMS
    .map((term) => ({ term, regex: termToRegex(term) }))
    .filter((entry) => entry.regex !== null);

function toAlphaSpace(str) {
    return str
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function buildVariants(rawText) {
    const base = stripInvisibleAndDiacritics(rawText);
    const punctJoined = joinPunctSeparatedLetters(base);
    const spaceJoined = joinSpaceSeparatedLetters(base);

    const plainAlpha = toAlphaSpace(base);
    const punctAlpha = toAlphaSpace(punctJoined);
    const spaceAlpha = toAlphaSpace(spaceJoined);

    const leetPunct = toAlphaSpace(decodeLeetspeak(punctJoined));
    const leetSpace = toAlphaSpace(decodeLeetspeak(spaceJoined));

    const variants = new Set([
        plainAlpha,
        punctAlpha,
        spaceAlpha,
        leetPunct,
        leetSpace,
        collapseRuns(leetPunct, 2),
        collapseRuns(leetPunct, 1),
        collapseRuns(leetSpace, 2),
        collapseRuns(leetSpace, 1),
    ]);
    variants.delete("");
    return {
        rawLower: base,
        variants: Array.from(variants),
    };
}

/**
 * Checks whether a message contains foul, abusive, bullying, or custom-banned terms.
 * @param {string} rawText
 * @param {{ extraWords?: string[], ignoredWords?: string[] }} [options]
 * @returns {{ matched: boolean, term: string | null }}
 */
function detectFoulLanguage(rawText, options = {}) {
    if (!rawText || typeof rawText !== "string") {
        return { matched: false, term: null };
    }

    const ignored = new Set(
        (options.ignoredWords || [])
            .map((w) => stripInvisibleAndDiacritics(w).trim())
            .filter(Boolean),
    );

    const extraEntries = [];
    for (const w of options.extraWords || []) {
        const clean = normalizeTermText(w);
        if (!clean || ignored.has(clean)) continue;
        const regex = termToRegex(clean);
        if (regex) extraEntries.push({ term: clean, regex });
    }

    const { rawLower, variants } = buildVariants(rawText);

    // 1. Check wildcard/censored forms (e.g. f**k, sh*t, b*tch)
    for (const pat of WILDCARD_PATTERNS) {
        if (ignored.has(pat.label)) continue;
        if (pat.regex.test(rawLower)) {
            return { matched: true, term: pat.label };
        }
    }

    // 2. Check custom group words first, then built-in dictionary
    for (const entry of extraEntries) {
        for (const textVariant of variants) {
            if (entry.regex.test(textVariant)) {
                return { matched: true, term: entry.term };
            }
        }
    }

    for (const entry of DEFAULT_TERM_ENTRIES) {
        if (ignored.has(entry.term)) continue;
        for (const textVariant of variants) {
            if (entry.regex.test(textVariant)) {
                return { matched: true, term: entry.term };
            }
        }
    }

    return { matched: false, term: null };
}

module.exports = {
    DEFAULT_TERMS,
    detectFoulLanguage,
    normalizeForWordList: normalizeTermText,
};
