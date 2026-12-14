import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY_AUTH_TOKEN = '@auth_token';
const KEY_AEPT_AUTH_TOKEN = 'aepttas_auth_token';
const KEY_USER_ID = '@auth_user_id';
const KEY_USER_NAME = '@auth_user_name';

/**
 * Saves the authentication token and user metadata to persistent storage.
 */
export async function saveAuthSession(token: string, userId: number, userName: string): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_AUTH_TOKEN, token);
    await AsyncStorage.setItem(KEY_AEPT_AUTH_TOKEN, token);
    await AsyncStorage.setItem(KEY_USER_ID, userId.toString());
    await AsyncStorage.setItem(KEY_USER_NAME, userName);
  } catch (error) {
    console.error('[AuthStorage] Error saving auth session:', error);
  }
}

/**
 * Retrieves the stored session API key/token.
 */
export async function getAuthToken(): Promise<string | null> {
  try {
    const token =
      (await AsyncStorage.getItem(KEY_AEPT_AUTH_TOKEN)) ||
      (await AsyncStorage.getItem(KEY_AUTH_TOKEN));
    return token || null;
  } catch (error) {
    console.error('[AuthStorage] Error getting auth token:', error);
    return null;
  }
}

/**
 * Builds Authorization Bearer headers if a session token is available.
 */
export async function getBearerAuthHeaders(
  extraHeaders: Record<string, string> = {},
): Promise<Record<string, string>> {
  const token = await getAuthToken();
  const headers: Record<string, string> = { ...extraHeaders };
  if (token && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Retrieves the stored user metadata.
 */
export async function getAuthUser(): Promise<{ id: number; name: string } | null> {
  try {
    const idStr = await AsyncStorage.getItem(KEY_USER_ID);
    const name = await AsyncStorage.getItem(KEY_USER_NAME);
    console.log('[AuthStorage] Retrieved user:', idStr, name);
    if (idStr && name) {
      return { id: parseInt(idStr, 10), name };
    }
    return null;
  } catch (error) {
    console.error('[AuthStorage] Error getting auth user:', error);
    return null;
  }
}

/**
 * Clears the session credentials from storage.
 */
export async function clearAuthSession(): Promise<void> {
  try {
    console.log('[AuthStorage] Clearing session storage...');
    await AsyncStorage.removeItem(KEY_AUTH_TOKEN);
    await AsyncStorage.removeItem(KEY_AEPT_AUTH_TOKEN);
    await AsyncStorage.removeItem(KEY_USER_ID);
    await AsyncStorage.removeItem(KEY_USER_NAME);
    console.log('[AuthStorage] Session storage cleared.');
  } catch (error) {
    console.error('[AuthStorage] Error clearing auth session:', error);
  }
}
