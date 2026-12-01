import { supabase, isSupabaseConfigured } from '../lib/supabase';
import {
  Investor,
  AssistanceOrder,
  AssistanceHistoryItem,
  AdminControls,
  ContactInquiry,
  LiveAssistanceActivity,
  ReferralWithdrawalRequest,
  PeerChatMessage,
} from '../types';

const TAG_REFERRAL_WDR = '__FBC_REF_WDR__';
const TAG_PEER_CHAT = '__FBC_PEER_CHAT__';
const TAG_LIVE_FEED = '__FBC_LIVE_FEED__';

const isInternalTag = (subject?: string | null) =>
  Boolean(
    subject &&
      (subject.startsWith(TAG_REFERRAL_WDR) ||
        subject.startsWith(TAG_PEER_CHAT) ||
        subject.startsWith(TAG_LIVE_FEED))
  );

// Serialize extended proof/confirmation fields cleanly inside proof_note JSON
interface SerializedProofMeta {
  __fbcProof: true;
  note?: string;
  proofSubmitted?: boolean;
  proofReceiptUrl?: string;
  proofReceiptName?: string;
  proofSubmittedAt?: string;
  recipientConfirmed?: boolean;
  recipientConfirmedAt?: string;
  adminApproved?: boolean;
  adminApprovedAt?: string;
}

const serializeOrderProofMeta = (order: AssistanceOrder): string | null => {
  const note = order.matchedWith?.proofNote || order.proofNote;
  const proofSubmitted = Boolean(order.proofSubmitted || order.matchedWith?.proofSubmitted);
  const proofReceiptUrl = order.proofReceiptUrl || order.matchedWith?.proofReceiptUrl;
  const proofReceiptName = order.proofReceiptName || order.matchedWith?.proofReceiptName;
  const proofSubmittedAt = order.proofSubmittedAt || order.matchedWith?.proofSubmittedAt;
  const recipientConfirmed = Boolean(order.recipientConfirmed || order.matchedWith?.recipientConfirmed);
  const recipientConfirmedAt = order.recipientConfirmedAt || order.matchedWith?.recipientConfirmedAt;
  const adminApproved = Boolean(order.adminApproved || order.matchedWith?.adminApproved);
  const adminApprovedAt = order.adminApprovedAt || order.matchedWith?.adminApprovedAt;

  if (
    !note &&
    !proofSubmitted &&
    !proofReceiptUrl &&
    !proofReceiptName &&
    !proofSubmittedAt &&
    !recipientConfirmed &&
    !recipientConfirmedAt &&
    !adminApproved &&
    !adminApprovedAt
  ) {
    return null;
  }

  // Avoid saving huge or ephemeral blob: URLs to DB
  const safeReceiptUrl =
    proofReceiptUrl && !proofReceiptUrl.startsWith('blob:') && proofReceiptUrl.length <= 280000
      ? proofReceiptUrl
      : undefined;

  const payload: SerializedProofMeta = {
    __fbcProof: true,
    note: note || undefined,
    proofSubmitted,
    proofReceiptUrl: safeReceiptUrl,
    proofReceiptName: proofReceiptName || undefined,
    proofSubmittedAt: proofSubmittedAt || undefined,
    recipientConfirmed,
    recipientConfirmedAt: recipientConfirmedAt || undefined,
    adminApproved,
    adminApprovedAt: adminApprovedAt || undefined,
  };
  return JSON.stringify(payload);
};

const parseOrderProofMeta = (raw: string | null | undefined): Partial<SerializedProofMeta> => {
  if (!raw) return {};
  try {
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.__fbcProof) {
        return parsed;
      }
    }
  } catch {
    // Fallback to plain note text
  }
  return { note: raw };
};

// Convert DB row to TypeScript Investor
export const mapDbToInvestor = (row: any): Investor => {
  const dm = row.direct_message;
  const hasRealDirectMessage = Boolean(dm && (dm.title || dm.message));

  return {
    id: row.id,
    fullName: row.full_name || '',
    email: row.email || '',
    phone: row.phone || '',
    password:
      row.password ||
      (row.routing_or_swift?.startsWith('pwd:') ? row.routing_or_swift.slice(4) : undefined) ||
      dm?._pwd ||
      undefined,
    bankDetails: {
      bankName: row.bank_name || '',
      accountNumber: row.account_number || '',
      accountName: row.account_name || '',
      routingOrSwift: row.routing_or_swift?.startsWith('pwd:')
        ? undefined
        : row.routing_or_swift || undefined,
    },
    referralCode: row.referral_code || 'FBC-0000',
    referredByCode: row.referred_by_code || undefined,
    referralCount: row.referral_count || 0,
    referralEarnings: Number(row.referral_earnings || 0),
    referralBonusHistory: Array.isArray(dm?._bonusHistory) ? dm._bonusHistory : [],
    walletBalance: Number(row.wallet_balance || 0),
    activeAssistance: Number(row.active_assistance || 0),
    totalAssisted: Number(row.total_assisted || 0),
    dividendPercent: Number(row.dividend_percent ?? 20),
    assistanceDate: row.assistance_date ? String(row.assistance_date).slice(0, 10) : '',
    withdrawalDate: row.withdrawal_date ? String(row.withdrawal_date).slice(0, 10) : '',
    dividendPaused: Boolean(row.dividend_paused),
    withdrawalLocked: Boolean(row.withdrawal_locked),
    directMessage: hasRealDirectMessage
      ? {
          id: dm.id || `msg-${row.id}`,
          title: dm.title || '',
          message: dm.message || '',
          timestamp: dm.timestamp || '',
          isBroadcast: Boolean(dm.isBroadcast),
          type: dm.type || 'info',
        }
      : null,
    status: row.status || 'PENDING',
  };
};

// Convert DB row to TypeScript AssistanceOrder
export const mapDbToOrder = (row: any): AssistanceOrder => {
  const meta = parseOrderProofMeta(row.proof_note);
  const proofSubmitted = Boolean(row.proof_submitted || meta.proofSubmitted);

  return {
    id: row.id,
    type: row.type,
    investorId: row.investor_id,
    investorName: row.investor_name,
    phone: row.phone,
    amount: Number(row.amount),
    bankDetails: {
      bankName: row.bank_name,
      accountNumber: row.account_number,
      accountName: row.account_name,
    },
    status: row.status,
    proofSubmitted,
    proofNote: meta.note,
    proofReceiptUrl: meta.proofReceiptUrl,
    proofReceiptName: meta.proofReceiptName,
    proofSubmittedAt: meta.proofSubmittedAt,
    recipientConfirmed: Boolean(meta.recipientConfirmed),
    recipientConfirmedAt: meta.recipientConfirmedAt,
    adminApproved: Boolean(meta.adminApproved),
    adminApprovedAt: meta.adminApprovedAt,
    matchedWith: row.matched_order_id
      ? {
          orderId: row.matched_order_id,
          investorId: row.matched_investor_id,
          investorName: row.matched_investor_name,
          phone: row.matched_phone,
          bankDetails: {
            bankName: row.matched_bank_name,
            accountNumber: row.matched_account_number,
            accountName: row.matched_account_name,
          },
          matchedAt: row.matched_at || '',
          proofSubmitted,
          proofNote: meta.note,
          proofReceiptUrl: meta.proofReceiptUrl,
          proofReceiptName: meta.proofReceiptName,
          proofSubmittedAt: meta.proofSubmittedAt,
          recipientConfirmed: Boolean(meta.recipientConfirmed),
          recipientConfirmedAt: meta.recipientConfirmedAt,
          adminApproved: Boolean(meta.adminApproved),
          adminApprovedAt: meta.adminApprovedAt,
        }
      : undefined,
    proofOfPaymentNote: row.proof_of_payment_note || undefined,
    createdAt: row.created_at || new Date().toISOString(),
  };
};

export const mapDbToHistory = (row: any): AssistanceHistoryItem => ({
  id: row.id,
  investorId: row.investor_id,
  sector: row.sector || 'Mechanized Grain & Hybrid Maize Production',
  amount: Number(row.amount || 0),
  expectedYield: Number(row.expected_yield || 0),
  dateAssisted: row.date_assisted ? String(row.date_assisted).slice(0, 10) : '',
  withdrawalDate: row.withdrawal_date ? String(row.withdrawal_date).slice(0, 10) : '',
  progressPercent: Number(row.progress_percent || 0),
  status: row.status || 'ACTIVE_GROWTH',
});

export const mapDbToInquiry = (row: any): ContactInquiry => ({
  id: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone || undefined,
  subject: row.subject,
  message: row.message,
  createdAt: row.created_at ? String(row.created_at).replace('T', ' ').slice(0, 16) : '',
  read: Boolean(row.read),
  resolved: Boolean(row.resolved),
});

// ----------------- Supabase Read Operations -----------------

export async function fetchInvestorsFromDb(): Promise<Investor[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('investors')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('Supabase investors fetch error:', error.message);
      return null;
    }
    return (data || []).map(mapDbToInvestor);
  } catch (err) {
    console.warn('Supabase fetch error:', err);
    return null;
  }
}

export async function fetchOrdersFromDb(): Promise<AssistanceOrder[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('assistance_orders')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('Supabase orders fetch error:', error.message);
      return null;
    }
    return (data || []).map(mapDbToOrder);
  } catch (err) {
    console.warn('Supabase fetch error:', err);
    return null;
  }
}

export async function fetchHistoryFromDb(): Promise<AssistanceHistoryItem[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('assistance_history')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('Supabase history fetch error:', error.message);
      return null;
    }
    return (data || []).map(mapDbToHistory);
  } catch (err) {
    console.warn('Supabase history fetch error:', err);
    return null;
  }
}

export async function fetchAdminControlsFromDb(): Promise<AdminControls | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.from('admin_controls').select('*').eq('id', 1).single();
    if (error) {
      console.warn('Supabase admin controls fetch error:', error.message);
      return null;
    }
    if (data) {
      return {
        globalDividendPaused: Boolean(data.global_dividend_paused),
        globalWithdrawalsLocked: Boolean(data.global_withdrawals_locked),
        systemNotice: data.system_notice || '',
        lastUpdated: data.last_updated || new Date().toISOString(),
      };
    }
    return null;
  } catch (err) {
    console.warn('Supabase fetch error:', err);
    return null;
  }
}

export async function fetchInquiriesFromDb(): Promise<ContactInquiry[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('contact_inquiries')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('Supabase inquiries fetch error:', error.message);
      return null;
    }
    return (data || [])
      .filter((row: any) => !isInternalTag(row.subject))
      .map(mapDbToInquiry);
  } catch (err) {
    console.warn('Supabase inquiries fetch error:', err);
    return null;
  }
}

export async function fetchReferralRequestsFromDb(): Promise<ReferralWithdrawalRequest[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('contact_inquiries')
      .select('*')
      .eq('subject', TAG_REFERRAL_WDR)
      .order('created_at', { ascending: false });
    if (error) {
      console.warn('Supabase referral requests fetch error:', error.message);
      return null;
    }
    const items: ReferralWithdrawalRequest[] = [];
    for (const row of data || []) {
      try {
        const parsed = JSON.parse(row.message);
        if (parsed && parsed.id && parsed.investorId) {
          items.push(parsed);
        }
      } catch {
        // Ignore malformed
      }
    }
    return items;
  } catch (err) {
    console.warn('Supabase referral requests fetch error:', err);
    return null;
  }
}

export async function fetchPeerChatFromDb(orderId: string): Promise<PeerChatMessage[] | null> {
  if (!supabase || !isSupabaseConfigured || !orderId) return null;
  try {
    const { data, error } = await supabase
      .from('contact_inquiries')
      .select('*')
      .eq('id', `chat-${orderId}`)
      .maybeSingle();
    if (error) {
      console.warn('Supabase peer chat fetch error:', error.message);
      return null;
    }
    if (!data?.message) return [];
    const parsed = JSON.parse(data.message);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Supabase peer chat fetch error:', err);
    return null;
  }
}

export async function fetchLiveActivitiesFromDb(): Promise<LiveAssistanceActivity[] | null> {
  if (!supabase || !isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase
      .from('contact_inquiries')
      .select('*')
      .eq('id', 'live-activities-feed')
      .maybeSingle();
    if (error) {
      console.warn('Supabase live feed fetch error:', error.message);
      return null;
    }
    if (!data?.message) return [];
    const parsed = JSON.parse(data.message);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Supabase live feed fetch error:', err);
    return null;
  }
}

// ----------------- Supabase Write Operations -----------------

const normalizeDateOrNull = (d?: string | null): string | null => {
  if (!d) return null;
  const trimmed = d.trim();
  if (!trimmed) return null;
  const iso = trimmed.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null;
};

export async function saveInvestorToDbDetailed(
  investor: Investor
): Promise<{ success: boolean; error?: string }> {
  if (!supabase || !isSupabaseConfigured) {
    return { success: false, error: 'Database connection is not configured.' };
  }
  try {
    const encodedRouting = investor.password
      ? `pwd:${investor.password}`
      : investor.bankDetails.routingOrSwift || null;

    const dmPayload: Record<string, any> = {};
    if (investor.directMessage && (investor.directMessage.title || investor.directMessage.message)) {
      Object.assign(dmPayload, investor.directMessage);
    }
    if (investor.password) {
      dmPayload._pwd = investor.password;
    }
    if (Array.isArray(investor.referralBonusHistory) && investor.referralBonusHistory.length > 0) {
      dmPayload._bonusHistory = investor.referralBonusHistory;
    }

    const { error } = await supabase.from('investors').upsert({
      id: investor.id,
      full_name: investor.fullName || 'Member',
      email: (investor.email || '').trim().toLowerCase(),
      phone: investor.phone || '',
      bank_name: investor.bankDetails?.bankName || 'Zenith Bank Plc',
      account_number: investor.bankDetails?.accountNumber || '',
      account_name: investor.bankDetails?.accountName || investor.fullName || '',
      routing_or_swift: encodedRouting,
      referral_code: investor.referralCode || `FBC-${Math.floor(1000 + Math.random() * 9000)}`,
      referred_by_code: investor.referredByCode || null,
      referral_count: investor.referralCount || 0,
      referral_earnings: investor.referralEarnings || 0,
      wallet_balance: investor.walletBalance || 0,
      active_assistance: investor.activeAssistance || 0,
      total_assisted: investor.totalAssisted || 0,
      dividend_percent: investor.dividendPercent ?? 20,
      assistance_date: normalizeDateOrNull(investor.assistanceDate),
      withdrawal_date: normalizeDateOrNull(investor.withdrawalDate),
      dividend_paused: Boolean(investor.dividendPaused),
      withdrawal_locked: Boolean(investor.withdrawalLocked),
      direct_message: Object.keys(dmPayload).length > 0 ? dmPayload : null,
      status: investor.status || 'PENDING',
    });

    if (error) {
      console.warn('Failed to upsert investor to Supabase:', error.message);
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    console.warn('Error saving investor to Supabase:', err);
    return { success: false, error: err?.message || 'Unexpected database error' };
  }
}

export async function saveInvestorToDb(investor: Investor): Promise<boolean> {
  const res = await saveInvestorToDbDetailed(investor);
  return res.success;
}

export async function deleteOrdersForInvestorFromDb(investorId: string): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error: err1 } = await supabase
      .from('assistance_orders')
      .delete()
      .eq('investor_id', investorId);
    const { error: err2 } = await supabase
      .from('assistance_orders')
      .delete()
      .eq('matched_investor_id', investorId);
    if (err1) console.warn('Failed deleting orders by investor_id:', err1.message);
    if (err2) console.warn('Failed deleting orders by matched_investor_id:', err2.message);
    return !err1 && !err2;
  } catch (err) {
    console.warn('Error deleting investor orders from Supabase:', err);
    return false;
  }
}

export async function deleteHistoryForInvestorFromDb(investorId: string): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase
      .from('assistance_history')
      .delete()
      .eq('investor_id', investorId);
    if (error) {
      console.warn('Failed deleting investor history:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error deleting investor history from Supabase:', err);
    return false;
  }
}

export async function deleteInvestorFromDb(investorId: string): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    await deleteOrdersForInvestorFromDb(investorId);
    await deleteHistoryForInvestorFromDb(investorId);
    const { error } = await supabase.from('investors').delete().eq('id', investorId);
    if (error) {
      console.warn('Failed to delete investor from Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error deleting investor from Supabase:', err);
    return false;
  }
}

export async function saveOrderToDb(
  order: AssistanceOrder,
  investorFallback?: Investor
): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const payload = {
      id: order.id,
      type: order.type,
      investor_id: order.investorId,
      investor_name: order.investorName,
      phone: order.phone,
      amount: order.amount,
      bank_name: order.bankDetails.bankName,
      account_number: order.bankDetails.accountNumber,
      account_name: order.bankDetails.accountName,
      status: order.status,
      matched_order_id: order.matchedWith?.orderId || null,
      matched_investor_id: order.matchedWith?.investorId || null,
      matched_investor_name: order.matchedWith?.investorName || null,
      matched_phone: order.matchedWith?.phone || null,
      matched_bank_name: order.matchedWith?.bankDetails?.bankName || null,
      matched_account_number: order.matchedWith?.bankDetails?.accountNumber || null,
      matched_account_name: order.matchedWith?.bankDetails?.accountName || null,
      matched_at: order.matchedWith?.matchedAt || null,
      proof_submitted: Boolean(order.proofSubmitted || order.matchedWith?.proofSubmitted),
      proof_note: serializeOrderProofMeta(order),
      proof_of_payment_note: order.proofOfPaymentNote || null,
    };

    const { error } = await supabase.from('assistance_orders').upsert(payload);
    if (error) {
      // Handle missing parent investor FK by ensuring investor exists first
      if (error.code === '23503' && investorFallback) {
        await saveInvestorToDb(investorFallback);
        const retry = await supabase.from('assistance_orders').upsert(payload);
        if (!retry.error) return true;
        console.warn('Failed retry saving order to Supabase:', retry.error.message);
        return false;
      }
      console.warn('Failed to save order to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving order to Supabase:', err);
    return false;
  }
}

export async function saveHistoryToDb(item: AssistanceHistoryItem): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('assistance_history').upsert({
      id: item.id,
      investor_id: item.investorId,
      sector: item.sector,
      amount: item.amount,
      expected_yield: item.expectedYield,
      date_assisted: normalizeDateOrNull(item.dateAssisted),
      withdrawal_date: normalizeDateOrNull(item.withdrawalDate),
      progress_percent: item.progressPercent,
      status: item.status,
    });
    if (error) {
      console.warn('Failed to save history item to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving history item to Supabase:', err);
    return false;
  }
}

export async function saveAdminControlsToDb(controls: AdminControls): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('admin_controls').upsert({
      id: 1,
      global_dividend_paused: controls.globalDividendPaused,
      global_withdrawals_locked: controls.globalWithdrawalsLocked,
      system_notice: controls.systemNotice,
      last_updated: new Date().toISOString(),
    });
    if (error) {
      console.warn('Failed to save admin controls to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving admin controls to Supabase:', err);
    return false;
  }
}

export async function saveInquiryToDb(inquiry: ContactInquiry): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').upsert({
      id: inquiry.id,
      name: inquiry.name,
      email: inquiry.email,
      phone: inquiry.phone || null,
      subject: inquiry.subject,
      message: inquiry.message,
      read: inquiry.read,
      resolved: inquiry.resolved,
    });
    if (error) {
      console.warn('Failed to save inquiry to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving inquiry to Supabase:', err);
    return false;
  }
}

export async function updateInquiryInDb(
  id: string,
  patch: Partial<Pick<ContactInquiry, 'read' | 'resolved'>>
): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').update(patch).eq('id', id);
    if (error) {
      console.warn('Failed to update inquiry in Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error updating inquiry in Supabase:', err);
    return false;
  }
}

export async function deleteInquiryFromDb(id: string): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').delete().eq('id', id);
    if (error) {
      console.warn('Failed to delete inquiry from Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error deleting inquiry from Supabase:', err);
    return false;
  }
}

export async function saveReferralRequestToDb(request: ReferralWithdrawalRequest): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').upsert({
      id: request.id,
      name: request.investorName,
      email: request.investorId,
      phone: request.phone || null,
      subject: TAG_REFERRAL_WDR,
      message: JSON.stringify(request),
      read: request.status !== 'PENDING',
      resolved: request.status === 'APPROVED',
    });
    if (error) {
      console.warn('Failed to save referral request to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving referral request to Supabase:', err);
    return false;
  }
}

export async function savePeerChatToDb(
  orderId: string,
  messages: PeerChatMessage[]
): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured || !orderId) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').upsert({
      id: `chat-${orderId}`,
      name: orderId,
      email: 'peer-chat@farmbaseclub.com',
      phone: null,
      subject: TAG_PEER_CHAT,
      message: JSON.stringify(messages),
      read: true,
      resolved: true,
    });
    if (error) {
      console.warn('Failed to save peer chat to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving peer chat to Supabase:', err);
    return false;
  }
}

export async function saveLiveActivitiesToDb(
  activities: LiveAssistanceActivity[]
): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;
  try {
    const { error } = await supabase.from('contact_inquiries').upsert({
      id: 'live-activities-feed',
      name: 'Live Activities Feed',
      email: 'feed@farmbaseclub.com',
      phone: null,
      subject: TAG_LIVE_FEED,
      message: JSON.stringify(activities.slice(0, 60)),
      read: true,
      resolved: true,
    });
    if (error) {
      console.warn('Failed to save live activities to Supabase:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Error saving live activities to Supabase:', err);
    return false;
  }
}
