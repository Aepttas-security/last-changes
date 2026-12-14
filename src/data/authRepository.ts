
import { saveAuthSession } from '../utils/authStorage';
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
