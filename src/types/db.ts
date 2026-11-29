import type { Booking } from '@/lib/booking';
import type { SplitType } from '@/lib/split';
import type { PaymentEntry } from '@/lib/payments';

export type Trip = {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  home_currency: string;
  default_currency: string;
  timezone: string;
  /** The single trip every device joins in the no-login MVP. */
  shared?: boolean;
  created_by: string;
  created_at: string;
  /** Accent colour (palette TRIP_THEMES); null = the default blue. */
  theme_color?: string | null;
  /** Cover photo in the trip-covers bucket: <trip_id>/<file>. */
  cover_path?: string | null;
  /** Category ids in the order chosen for this trip (0017); others follow in their default order. */
  category_order?: string[] | null;
  /** This trip's own payment methods, by name (0017). */
  payment_methods?: string[];
  /** All of the trip's payment methods in order, with their edits (0031); null = never edited. See lib/payments `paymentEntries`. */
  payment_config?: PaymentEntry[] | null;
  /** The card's foreign-transaction fee, % (0019); null = none. */
  card_fx_fee_pct?: number | string | null;
  /** Destinations, ISO country codes, for VAT refund rules (0019). */
  countries?: string[];
};

export type Member = {
  id: string;
  trip_id: string;
  user_id: string;
  display_name: string;
  color: string;
  role: 'owner' | 'member';
  joined_at: string;
  /** Set when the trip creator removed this partner (0014); the row stays for history. */
  removed_at?: string | null;
  /** Profile photo in the member-photos bucket (0016); null shows the initial. */
  photo_path?: string | null;
  /** Card foreign-transaction fee (%) of this person's card (0021); null = none set. */
  card_fx_fee_pct?: number | string | null;
};

export type Category = {
  id: string;
  trip_id: string | null;
  key: string | null;
  name: string;
  icon: string;
  color: string;
  sort_order: number;
  archived: boolean;
  /** Small picture shown instead of the emoji (data URL, 0017). */
  image?: string | null;
  /** Set on built-ins this trip edited (from category_overrides). */
  renamed?: boolean;
  hidden?: boolean;
  edited?: boolean;
};

/** A trip's edit of a shared built-in category. Null fields keep the default. */
export type CategoryOverride = {
  trip_id: string;
  category_id: string;
  name: string | null;
  icon: string | null;
  color: string | null;
  image?: string | null;
  hidden: boolean;
};

export type ExpenseSplit = {
  expense_id: string;
  member_id: string;
  weight: string;
  share_pct: string | null;
  share_original_minor: number | null;
  share_ils_minor: number;
};

export type ExpenseSource = 'manual' | 'smart_import' | 'shortcut_notification' | 'shortcut_wallet' | 'shortcut_share' | 'statement_import' | 'voice';

export type Expense = {
  id: string;
  trip_id: string;
  kind: 'expense' | 'settlement';
  created_by: string;
  updated_by: string;
  /** null: paid from joint money (see migration 0012). */
  paid_by_member_id: string | null;
  amount_minor: number;
  currency: string;
  fx_rate: string;
  fx_source: string;
  fx_rate_date: string | null;
  fx_fetched_at: string | null;
  fx_is_manual: boolean;
  amount_ils_minor: number;
  category_id: string | null;
  description: string;
  notes: string | null;
  occurred_at: string;
  receipt_path: string | null;
  /** A built-in key (see lib/payments) or one of the trip's own names. */
  payment_method: string | null;
  split_type: SplitType;
  /** Card fee (%) included in amount_ils_minor (0019). numeric: may arrive as a string. */
  fx_fee_pct?: number | string;
  /** Bought tax free (VAT refund), and in which country (0019). */
  tax_free?: boolean;
  vat_country?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  client_id?: string | null;
  /** Where it came from (0024). Older rows / app versions: 'manual'. */
  source?: ExpenseSource;
  /** Business name read from a card payment (0024). */
  merchant?: string | null;
  /** 'pending_review': added by a Shortcut, waiting for its owner's OK; only they see it. */
  review_status?: 'confirmed' | 'pending_review';
  /** What the card statement billed in the home currency (statement matcher). */
  billed_ils_minor?: number | null;
  /** Flight / hotel details (Smart Booking Card). */
  booking_details?: Booking | null;
  /** Voice expenses (0027): where each field came from (spoken / inferred / default / unresolved / edited). */
  field_sources?: Record<string, string> | null;
  /** Where it was added (0028), when the phone knew. */
  lat?: number | null;
  lng?: number | null;
  location_name?: string | null;
  expense_splits: ExpenseSplit[];
  /** Only on expenses with a change queued on this device and not yet saved on the server. */
  pending?: 'waiting' | 'failed';
  pending_error?: string;
  /** Which change is queued: a new expense, an edit of a saved one, or a delete that failed. */
  pending_op?: 'create' | 'update' | 'delete' | 'restore';
};

export type Budget = {
  id: string;
  trip_id: string;
  scope: 'total' | 'daily' | 'category' | 'member';
  category_id: string | null;
  member_id: string | null;
  amount_ils_minor: number;
};

/** One published rate: home currency per 1 unit, with its own date and source. */
export type RateEntry = { rate: string; date: string; source: string };

export type RatesSnapshot = {
  requested_date: string;
  fetched_at: string | null;
  rates: Record<string, RateEntry>;
};

/** The trip checklist's three lists (0026): two shared, "brought" only for its owner. */
export type ChecklistList = 'to_pack' | 'to_buy_do' | 'brought';

export type ChecklistItem = {
  id: string;
  trip_id: string;
  user_id: string;
  list_type: ChecklistList;
  title: string;
  is_checked: boolean;
  sort_order: number;
  created_at: string;
  updated_at?: string;
};
