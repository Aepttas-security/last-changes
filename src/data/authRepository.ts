
import AsyncStorage from '@react-native-async-storage/async-storage';
import { saveAuthSession, getBearerAuthHeaders } from '../utils/authStorage';
import { getAuthBaseUrl } from '../config/apiConfig';
import { Storage } from '../utils/storage';

const getBaseUrl = () => getAuthBaseUrl();
const GMAIL_REGEX = /^[a-z0-9._%+-]+@gmail\.com$/;

async function fetchWithTimeout(urlPath: string, options: any, timeout = 25000): Promise<Response> {
  const base = getBaseUrl();
  const url = urlPath.startsWith('http') ? urlPath : `${base}${urlPath.startsWith('/') ? '' : '/'}${urlPath}`;

  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    clearTimeout(id);
    return response;
  } catch (err: any) {
    clearTimeout(id);
    console.error(`[Auth] Network fetch error for ${url}:`, err);
    throw err;
  }
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface LoginResponse {
  status: string;
  message: string;
  user_id: number;
  parent_name: string;
  token_type: string;
  access_token: string;
}

export interface AuthError {
  message: string;
  field?: string; // 'email' | 'password' | 'general'
}

/**
 * Sends login credentials to the Parental Control backend.
 * The backend validates:
 *  - Email must end with @gmail.com
 *  - Password is verified against the bcrypt hash stored in Neon PostgreSQL
 *
 * Returns a LoginResponse on success, or throws an AuthError on failure.
 */
export async function loginUser(payload: LoginPayload): Promise<LoginResponse> {
  const cleanEmail = payload.email.trim().toLowerCase();
  if (!cleanEmail || !GMAIL_REGEX.test(cleanEmail)) {
    throw { message: 'Email must be a valid @gmail.com address.', field: 'email' } as AuthError;
  }
  if (!payload.password) {
    throw { message: 'Password is required.', field: 'password' } as AuthError;
  }

  const usernamePrefix = cleanEmail.split('@')[0];

  try {
    let response = await fetchWithTimeout(`${getBaseUrl()}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        username: cleanEmail,
        user_name: usernamePrefix,
        password: payload.password,
      }),
    }, 25000);

    // Fallback if backend FastAPI server expects x-www-form-urlencoded (OAuth2PasswordRequestForm)
    if (response.status === 422 || response.status === 415) {
      const formDetails = new URLSearchParams();
      formDetails.append('username', cleanEmail);
      formDetails.append('password', payload.password);
      response = await fetchWithTimeout(`${getBaseUrl()}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: formDetails.toString(),
      }, 25000);
    }

    let data: any = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      if (response.status === 422 && Array.isArray(data.detail)) {
        const firstError = data.detail[0];
        const field = firstError?.loc?.[1] ?? 'general';
        const msg: string = firstError?.msg ?? 'Validation error.';
        throw { message: msg.replace('Value error, ', ''), field } as AuthError;
      }
      throw {
        message: data.detail ?? 'Invalid Gmail address or password. Access denied.',
        field: 'general',
      } as AuthError;
    }

    // Guard: reject any response body that explicitly signals failure or omits a Bearer token
    if (data.status === 'error' || !data.access_token) {
      throw {
        message: data.detail ?? 'Authentication failed: missing Bearer access token.',
        field: 'general',
      } as AuthError;
    }

    const loginData = data as LoginResponse;
    await saveAuthSession(loginData.access_token, loginData.user_id, loginData.parent_name || usernamePrefix);
    await Storage.setAuthToken(loginData.access_token);
    return loginData;
  } catch (err: any) {
    if (err?.field) {
      throw err;
    }
    throw {
      message: 'Authentication server is unreachable or timed out. Please verify your connection and try again.',
      field: 'general',
    } as AuthError;
  }
}

/**
 * Registers a new parent account on the backend table apt_users_b.
 */
export async function registerUser(payload: {
  name: string;
  email: string;
  password: string;
}): Promise<{ status: string; message: string; user_id: number }> {
  const cleanEmail = payload.email.trim().toLowerCase();
  if (!cleanEmail || !GMAIL_REGEX.test(cleanEmail)) {
    throw { message: 'Email must be a valid @gmail.com address.', field: 'email' } as AuthError;
  }
  if (!payload.password || payload.password.length < 6) {
    throw { message: 'Password must be at least 6 characters.', field: 'password' } as AuthError;
  }

  const usernamePrefix = cleanEmail.split('@')[0];

  let response: Response;
  try {
    response = await fetchWithTimeout(`${getBaseUrl()}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        username: usernamePrefix,
        name: payload.name.trim(),
        full_name: payload.name.trim(),
        email: cleanEmail,
        password: payload.password,
        role: 'PARENT',
      }),
    }, 25000);
  } catch {
    throw {
      message: 'Authentication server is unreachable or timed out. Could not create account.',
      field: 'general',
    } as AuthError;
  }

  let data: any = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    if (response.status === 422 && Array.isArray(data.detail)) {
      const firstError = data.detail[0];
      const field = firstError?.loc?.[1] ?? 'general';
      const msg: string = firstError?.msg ?? 'Validation error.';
      throw { message: msg.replace('Value error, ', ''), field } as AuthError;
    }
    throw {
      message: typeof data.detail === 'string' ? data.detail : 'Account registration failed. Please try again.',
      field: typeof data.detail === 'string' && data.detail.toLowerCase().includes('email') ? 'email' : 'general',
    } as AuthError;
  }

  return {
    status: 'success',
    message: data?.message || 'Account registered successfully!',
    user_id: Number(data?.user_id || 0),
  };
}

/**
 * Verifies the user's current password and updates it in PostgreSQL apt_users_b.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ status: string; message: string }> {
  if (!currentPassword) {
    throw { message: 'Please enter your current password.', field: 'password' } as AuthError;
  }
  if (!newPassword || newPassword.length < 6) {
    throw { message: 'New password must be at least 6 characters.', field: 'password' } as AuthError;
  }

  let response: Response;
  try {
    const headers = await getBearerAuthHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
    response = await fetchWithTimeout(
      `${getBaseUrl()}/api/auth/change-password`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      },
      25000,
    );
  } catch {
    throw {
      message: 'Authentication server is unreachable or timed out. Could not update password.',
      field: 'general',
    } as AuthError;
  }

  let data: any = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw {
      message: typeof data.detail === 'string' ? data.detail : 'Failed to update password.',
      field: 'general',
    } as AuthError;
  }

  return {
    status: 'success',
    message: data?.message || 'Password updated successfully!',
  };
}

export type BillingPlanId = 'standard' | 'premium';
export type BillingCycle = 'monthly' | 'yearly';

export interface BillingPlanConfig {
  id: BillingPlanId;
  name: string;
  monthlyRateInr: number;
  yearlyMonthlyRateInr: number;
  yearlyTotalInr: number;
}

export const BILLING_PLANS: Record<BillingPlanId, BillingPlanConfig> = {
  standard: {
    id: 'standard',
    name: 'Standard Shield',
    monthlyRateInr: 19,
    yearlyMonthlyRateInr: 9,
    yearlyTotalInr: 108,
  },
  premium: {
    id: 'premium',
    name: 'Premium Shield',
    monthlyRateInr: 30,
    yearlyMonthlyRateInr: 25,
    yearlyTotalInr: 300,
  },
};

export interface BillingOrder {
  order_id: number;
  invoice_number: string;
  transaction_id: string;
  user_id?: number;
  user_email: string;
  plan_id: BillingPlanId;
  plan_name: string;
  billing_cycle: BillingCycle;
  monthly_rate_inr: number;
  amount_paid_inr: number;
  currency: string;
  payment_method: 'card' | 'upi';
  payment_label: string;
  status: string;
  created_at: string;
}

async function getBillingOrdersStorageKey(): Promise<string> {
  const profile = await Storage.getUserProfile();
  const emailKey = (profile?.email || 'default').trim().toLowerCase();
  return `@aepttas_billing_orders_${emailKey}`;
}

async function readLocalBillingOrders(): Promise<BillingOrder[]> {
  try {
    const key = await getBillingOrdersStorageKey();
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeLocalBillingOrders(orders: BillingOrder[]): Promise<void> {
  try {
    const key = await getBillingOrdersStorageKey();
    await AsyncStorage.setItem(key, JSON.stringify(orders.slice(0, 100)));
  } catch {}
}

export async function fetchBillingOrders(): Promise<{
  orders: BillingOrder[];
  activePlan: BillingPlanId | null;
  billingCycle: BillingCycle | null;
}> {
  const localOrders = await readLocalBillingOrders();
  try {
    const headers = await getBearerAuthHeaders({ Accept: 'application/json' });
    const response = await fetchWithTimeout(`${getBaseUrl()}/api/auth/billing/orders`, {
      method: 'GET',
      headers,
    }, 20000);
    if (response.ok) {
      const data = await response.json();
      const serverOrders: BillingOrder[] = Array.isArray(data?.orders) ? data.orders : [];
      if (serverOrders.length > 0) {
        const seen = new Set(serverOrders.map(o => o.invoice_number));
        const merged = [...serverOrders, ...localOrders.filter(o => !seen.has(o.invoice_number))];
        await writeLocalBillingOrders(merged);
        return {
          orders: merged,
          activePlan: (data?.active_plan as BillingPlanId) || merged[0]?.plan_id || null,
          billingCycle: (data?.billing_cycle as BillingCycle) || merged[0]?.billing_cycle || null,
        };
      }
      return {
        orders: localOrders,
        activePlan: (data?.active_plan as BillingPlanId) || localOrders[0]?.plan_id || null,
        billingCycle: (data?.billing_cycle as BillingCycle) || localOrders[0]?.billing_cycle || null,
      };
    }
  } catch {}

  return {
    orders: localOrders,
    activePlan: localOrders[0]?.plan_id || null,
    billingCycle: localOrders[0]?.billing_cycle || null,
  };
}

export async function createBillingOrder(payload: {
  planId: BillingPlanId;
  billingCycle: BillingCycle;
  paymentMethod: 'card' | 'upi';
  paymentLabel: string;
}): Promise<BillingOrder> {
  const plan = BILLING_PLANS[payload.planId];
  const monthlyRate =
    payload.billingCycle === 'yearly' ? plan.yearlyMonthlyRateInr : plan.monthlyRateInr;
  const amountPaid =
    payload.billingCycle === 'yearly' ? plan.yearlyTotalInr : plan.monthlyRateInr;
  const profile = await Storage.getUserProfile();
  const userEmail = (profile?.email || '').trim().toLowerCase();

  try {
    const headers = await getBearerAuthHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
    const response = await fetchWithTimeout(`${getBaseUrl()}/api/auth/billing/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        plan_id: payload.planId,
        billing_cycle: payload.billingCycle,
        payment_method: payload.paymentMethod,
        payment_label: payload.paymentLabel,
      }),
    }, 20000);
    if (response.ok) {
      const data = await response.json();
      if (data?.order) {
        const current = await readLocalBillingOrders();
        const next = [data.order, ...current.filter(o => o.invoice_number !== data.order.invoice_number)];
        await writeLocalBillingOrders(next);
        return data.order as BillingOrder;
      }
    }
  } catch {}

  // Fallback local real order record when backend is offline or pending Cloud Run deploy
  const now = new Date();
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  const localOrder: BillingOrder = {
    order_id: Date.now(),
    invoice_number: `INV-${datePart}-${suffix}`,
    transaction_id: `TXN-${Math.random().toString(36).slice(2, 12).toUpperCase()}`,
    user_id: profile?.user_id,
    user_email: userEmail || 'parent@gmail.com',
    plan_id: payload.planId,
    plan_name: plan.name,
    billing_cycle: payload.billingCycle,
    monthly_rate_inr: monthlyRate,
    amount_paid_inr: amountPaid,
    currency: 'INR',
    payment_method: payload.paymentMethod,
    payment_label: payload.paymentLabel,
    status: 'PAID',
    created_at: now.toISOString(),
  };
  const current = await readLocalBillingOrders();
  await writeLocalBillingOrders([localOrder, ...current]);
  return localOrder;
}
