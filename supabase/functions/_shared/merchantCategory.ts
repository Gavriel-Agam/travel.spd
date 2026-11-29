// Picks one of the trip's categories for a card payment from its business
// name (English or Hebrew), with no AI: a brand category added from the bank
// ("b:starbucks"), a category whose own name is in the business name, then
// topics ("coffee", "קפה", "Starbucks" -> the trip's coffee category if there
// is one, else Restaurants). Null when nothing fits (the caller keeps Other).
// Shared by the app (Approve / Edit) and the ingest-smart-item Edge Function.

export type GuessCategory = {
  id: string;
  /** Built-in key ('restaurants', 'other', ...), null for the trip's own. */
  key: string | null;
  name: string;
  icon?: string | null;
  archived?: boolean;
  hidden?: boolean;
};

/** Lower case, no accents or Hebrew vowel marks, words split on anything that isn't a letter or digit. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-֑ͯ-ׇ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const HEBREW = /[֐-׿]/;

/** Is `word` in the normalized text? Hebrew of 3+ letters: anywhere (ב/ה/ל prefixes); long Latin words: inside a joined name too ("starbuckscoffee"); short ones: as a whole word. */
function has(text: string, word: string): boolean {
  const w = normalizeText(word);
  if (!w) return false;
  if (HEBREW.test(w) && w.length >= 3) return text.includes(w);
  if (w.replace(/ /g, '').length >= 5) return text.replace(/ /g, '').includes(w.replace(/ /g, ''));
  return ` ${text} `.includes(` ${w} `);
}

/** How a bank brand appears in a business name. */
const BRAND_ALIASES: Record<string, string[]> = {
  '7eleven': ['7 eleven', '7eleven', 'seven eleven', 'סבן אילבן'],
  familymart: ['familymart', 'family mart'],
  lawson: ['lawson'],
  grab: ['grab'],
  gojek: ['gojek', 'go jek'],
  bolt: ['bolt'],
  shopee: ['shopee'],
  uber: ['uber'],
  lidl: ['lidl'],
  carrefour: ['carrefour'],
  starbucks: ['starbucks', 'סטארבקס'],
  mcdonalds: ['mcdonald', 'mc donald', 'מקדונלד'],
  burgerking: ['burger king', 'burgerking'],
  kfc: ['kfc'],
  decathlon: ['decathlon'],
  zara: ['zara'],
  hm: ['h m', 'hennes'],
  uniqlo: ['uniqlo'],
  ikea: ['ikea', 'איקאה'],
  airbnb: ['airbnb'],
  booking: ['booking com', 'bookingcom'],
};

type Topic = { words: string[]; names: string[]; keys: string[] };

/** In order: the first topic with a category in the trip wins (coffee before restaurants). */
const TOPICS: Topic[] = [
  {
    words: ['coffee', 'cafe', 'caffe', 'caffè', 'kafe', 'espresso', 'cappuccino', 'starbucks', 'aroma', 'costa', 'highlands', 'phuc long', 'ca phe', 'caphe', 'kopi', 'tim hortons', 'dunkin', 'קפה', 'ארומה', 'קפוצינו', 'אספרסו', 'סטארבקס', 'גרג', 'לנדוור'],
    names: ['קפה', 'coffee', 'cafe', 'קפיטריה'],
    keys: ['restaurants'],
  },
  {
    words: ['bakery', 'boulangerie', 'patisserie', 'pastry', 'donut', 'מאפייה', 'מאפה'],
    names: ['מאפ', 'bakery', 'קפה', 'coffee'],
    keys: ['restaurants'],
  },
  {
    words: ['street food', 'hawker', 'food court', 'foodcourt', 'banh mi', 'dim sum', 'דוכן', 'אוכל רחוב'],
    names: ['אוכל רחוב', 'street food'],
    keys: ['street_food', 'restaurants'],
  },
  {
    words: ['restaurant', 'ristorante', 'bistro', 'brasserie', 'trattoria', 'osteria', 'taverna', 'grill', 'steakhouse', 'pizza', 'pizzeria', 'burger', 'sushi', 'ramen', 'noodle', 'kitchen', 'eatery', 'diner', 'bbq', 'pho', 'vegan', 'mcdonald', 'kfc', 'burger king', 'subway', 'domino', 'מסעדה', 'מסעדת', 'פיצה', 'המבורגר', 'סושי', 'שווארמה', 'פלאפל', 'גריל'],
    names: ['מסעד', 'אוכל', 'restaurant', 'food', 'dining'],
    keys: ['restaurants'],
  },
  {
    words: ['bar', 'pub', 'brewery', 'beer', 'cocktail', 'wine', 'club', 'lounge', 'tavern', 'izakaya', 'בר', 'פאב', 'בירה', 'מועדון'],
    names: ['בר', 'אלכוהול', 'בילוי', 'bar', 'nightlife', 'drinks'],
    keys: ['nightlife'],
  },
  {
    words: ['pharmacy', 'pharmacie', 'farmacia', 'apotheke', 'drugstore', 'clinic', 'hospital', 'dental', 'medical', 'watsons', 'guardian', 'boots', 'long chau', 'pharmacity', 'בית מרקחת', 'סופר פארם', 'מרפאה', 'רופא'],
    names: ['בריאות', 'תרופות', 'מרקחת', 'health', 'pharmacy'],
    keys: ['health'],
  },
  {
    words: ['supermarket', 'minimart', 'mini mart', 'minimarket', 'grocery', 'groceries', 'mart', '7 eleven', '7eleven', 'familymart', 'family mart', 'lawson', 'ministop', 'circle k', 'winmart', 'lotte mart', 'big c', 'tesco', 'lidl', 'carrefour', 'aldi', 'spar', 'rewe', 'edeka', 'monoprix', 'שופרסל', 'רמי לוי', 'סופר', 'מכולת', 'מרקט'],
    names: ['סופר', 'מכולת', 'קניות מזון', 'grocer', 'supermarket'],
    keys: ['groceries'],
  },
  {
    words: ['airline', 'airlines', 'airways', 'air asia', 'airasia', 'vietjet', 'bamboo airways', 'el al', 'israir', 'arkia', 'wizz', 'ryanair', 'easyjet', 'lufthansa', 'emirates', 'thai airways', 'טיסה', 'טיסות', 'אל על', 'ישראייר', 'ארקיע'],
    names: ['טיס', 'flight'],
    keys: ['flights'],
  },
  {
    words: ['hotel', 'hostel', 'resort', 'motel', 'guesthouse', 'guest house', 'homestay', 'villa', 'inn', 'airbnb', 'booking com', 'agoda', 'expedia', 'מלון', 'אכסניה', 'צימר'],
    names: ['לינה', 'מלון', 'hotel', 'accommodation', 'lodging'],
    keys: ['accommodation'],
  },
  {
    words: ['taxi', 'cab', 'grab', 'gojek', 'bolt', 'uber', 'lyft', 'xanh sm', 'metro', 'mrt', 'bts', 'subway station', 'railway', 'rail', 'train', 'bus', 'ferry', 'parking', 'petrol', 'fuel', 'gas station', 'toll', 'car rental', 'rent a car', 'מונית', 'רכבת', 'אוטובוס', 'חניה', 'דלק', 'גט טקסי'],
    names: ['תחבור', 'מונית', 'נסיעות', 'transport', 'taxi'],
    keys: ['transportation'],
  },
  {
    words: ['museum', 'tour', 'tours', 'ticket', 'tickets', 'zoo', 'aquarium', 'theme park', 'waterpark', 'cinema', 'theatre', 'theater', 'spa', 'massage', 'klook', 'kkday', 'getyourguide', 'viator', 'מוזיאון', 'סיור', 'כרטיס', 'עיסוי', 'ספא'],
    names: ['אטרקצי', 'פעילו', 'בילוי', 'activit', 'attraction'],
    keys: ['activities'],
  },
  {
    words: ['shop', 'store', 'boutique', 'mall', 'outlet', 'duty free', 'uniqlo', 'zara', 'decathlon', 'ikea', 'shopee', 'lazada', 'amazon', 'קניון', 'חנות', 'דיוטי פרי'],
    names: ['קניות', 'shopping'],
    keys: ['shopping'],
  },
];

const usable = (c: GuessCategory) => !c.archived && !c.hidden && c.key !== 'other';

/** The category id for this business name, or null (keep Other). */
export function guessCategory(text: string | null | undefined, categories: readonly GuessCategory[]): string | null {
  const t = normalizeText(text ?? '');
  if (!t) return null;
  const cats = categories.filter(usable);
  const own = cats.filter((c) => !c.key);

  // 1. A brand category from the bank, by its brand's names
  for (const c of own) {
    const id = c.icon?.startsWith('b:') ? c.icon.slice(2) : null;
    if (id && (BRAND_ALIASES[id] ?? [id]).some((a) => has(t, a))) return c.id;
  }
  // 2. A category of the trip whose own name is in the business name ("Uniqlo", "Grab")
  for (const c of own) {
    const n = normalizeText(c.name);
    if (n.length >= 3 && has(t, n)) return c.id;
  }
  // 3. Topics: the trip's own category for it, else the built-in
  for (const topic of TOPICS) {
    if (!topic.words.some((w) => has(t, w))) continue;
    const hints = topic.names.map(normalizeText);
    const mine = own.find((c) => {
      const n = normalizeText(c.name);
      return n.length >= 2 && hints.some((h) => n.includes(h) || h.includes(n));
    });
    if (mine) return mine.id;
    for (const k of topic.keys) {
      const builtIn = cats.find((c) => c.key === k);
      if (builtIn) return builtIn.id;
    }
  }
  return null;
}

/** Still on the default: no category, or the built-in Other. */
export function isDefaultCategory(categoryId: string | null | undefined, categories: readonly GuessCategory[]): boolean {
  if (!categoryId) return true;
  return categories.find((c) => c.id === categoryId)?.key === 'other';
}
