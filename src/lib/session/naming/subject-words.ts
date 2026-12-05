// The words of a request that say what it is about, and whether two of them are
// forms of one word. Unicode-aware: Intl.Segmenter finds the words in any
// script, Hebrew and unspaced scripts included.

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "word" });

// Words that ask for something without saying about what: grammar, politeness,
// approval and the verbs every coding request shares. Left in, any two requests
// would look alike.
const FILLER_WORDS = new Set(
  `a about add after again all also an and any are as at be because been before but by can change check code
  could do does done file fix for from get go good great has have how i if in into is it its just let like looks make me merge more
  commit continue push release ship perfect nice
  my new no not now of ok on one only or our out please run same see should so some still test tests than
  thank thanks that the their them then there these they thing this to too try up update use us very want was
  we what when where which why will with work works would yes you your
  אבל או אותה אותו אז אחרי איך אין אם אני אנחנו את אתה אפשר בבקשה בדוק בוא גם הוא היא הזה הזאת הם זה זאת
  טוב יש כדי כי כמו כן כל לא לבדוק להוסיף לעשות לתקן מה עם על עוד עכשיו פה צריך רוצה רק של שוב שם שלי
  תבדוק תודה תוסיף תעשה תקן תריץ תשנה`.split(/\s+/)
);

const HEBREW_FINAL_LETTERS = new Map([
  ["ך", "כ"],
  ["ם", "מ"],
  ["ן", "נ"],
  ["ף", "פ"],
  ["ץ", "צ"]
]);
/** The one-letter words Hebrew writes joined to the next: and, the, in, to,
 *  from, that, as. */
const HEBREW_PREFIXED = /^[ובהלמשכ][א-ת]/;
/** Latin accents and Hebrew points, which one writer types and another leaves. */
const OPTIONAL_MARKS = /[̀-֑ͯ-ׇ]/g;
/** What joins words inside identifiers, paths and compounds. */
const JOINERS = /[־_./\\:-]/g;
const NUMBER = /^\p{N}+$/u;
/** The shortest stem two forms of a word share: a Hebrew root has three
 *  letters, and so do the shortest English words worth matching. */
const MINIMUM_STEM_LENGTH = 3;
/** Long words agreeing this far are one word with another ending. */
const SHARED_STEM_LENGTH = 5;

function normalized(text: string) {
  return text
    .replaceAll(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replaceAll(JOINERS, " ")
    .normalize("NFD")
    .replaceAll(OPTIONAL_MARKS, "")
    .normalize("NFC")
    .toLowerCase();
}

/** The distinct words of `text` that can name a subject. */
export function subjectWords(text: string) {
  const words = new Set<string>();
  for (const { segment, isWordLike } of SEGMENTER.segment(normalized(text))) {
    const isSubject = isWordLike === true && segment.length > 1 && !NUMBER.test(segment) && !FILLER_WORDS.has(segment);
    if (isSubject) {
      words.add(segment.replaceAll(/[ךםןףץ]/g, letter => HEBREW_FINAL_LETTERS.get(letter) ?? letter));
    }
  }

  return [...words];
}

function forms(word: string) {
  const isPrefixed = word.length > MINIMUM_STEM_LENGTH && HEBREW_PREFIXED.test(word);
  return isPrefixed ? [word, word.slice(1)] : [word];
}

function isSameStem({ word, other }: { word: string; other: string }) {
  if (word === other) {
    return true;
  }

  const [shorter, longer] = word.length <= other.length ? [word, other] : [other, word];
  if (shorter.length < MINIMUM_STEM_LENGTH) {
    return false;
  }

  const isAffixed = longer.startsWith(shorter) || longer.endsWith(shorter);
  const isReinflected = shorter.length >= SHARED_STEM_LENGTH && longer.startsWith(shorter.slice(0, SHARED_STEM_LENGTH));
  return isAffixed || isReinflected;
}

/** Whether two subject words are forms of one word. */
export function isRelatedWord({ word, other }: { word: string; other: string }) {
  return forms(word).some(form =>
    forms(other).some(otherForm =>
      isSameStem({
        word: form,
        other: otherForm
      })
    )
  );
}
