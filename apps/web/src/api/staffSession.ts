import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { ApiClientError, apiClient, setUnauthorizedHandler } from './client';
import type { StaffProfile, StaffRole } from './types';

export function roleHomePath(role: StaffRole): string {
  switch (role) {
    case 'COUNTER':
      return '/counter';
    case 'KOT':
      return '/kot';
    case 'DELIVERY_BOY':
      return '/delivery';
    case 'ADMIN':
      return '/admin';
  }
}

export function loginPathForPathname(pathname: string): string {
  if (pathname.startsWith('/counter') || pathname.startsWith('/kds') || pathname.startsWith('/kot')) {
    return '/pair';
  }
  return '/staff/login';
}

export interface StaffSessionState {
  status: 'loading' | 'authenticated' | 'forbidden' | 'error';
  user: StaffProfile | null;
  error: string | null;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

/**
 * Loads the authenticated staff/terminal profile (#25 GET /api/auth/staff/me),
 * enforces pin_change_required -> /staff/change-pin, and wires 401 redirects.
 */
export function useStaffSession(allowedRoles?: readonly StaffRole[]): StaffSessionState {
  const [location, setLocation] = useLocation();
  const [status, setStatus] = useState<StaffSessionState['status']>('loading');
  const [user, setUser] = useState<StaffProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allowedKey = allowedRoles ? allowedRoles.join(',') : '';

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (location.startsWith('/pair') || location.startsWith('/staff/login')) {
        return;
      }
      setLocation(loginPathForPathname(location));
    });
    return () => setUnauthorizedHandler(null);
  }, [location, setLocation]);

  const loadSession = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const me = await apiClient.get<StaffProfile>('/auth/staff/me', { staffAuth: true });
      if (me.pin_change_required && !location.startsWith('/staff/change-pin')) {
        setUser(me);
        setLocation('/staff/change-pin');
        return;
      }
      if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(me.role)) {
        setUser(me);
        setStatus('forbidden');
        return;
      }
      setUser(me);
      setStatus('authenticated');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        setUser(null);
        setLocation(loginPathForPathname(location));
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to verify staff session');
      setStatus('error');
    }
  }, [allowedKey, location, setLocation]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/staff/logout', {}, { staffAuth: true });
    } catch {
      // Clear navigation state regardless of network response.
    }
    setUser(null);
    setLocation(loginPathForPathname(location));
  }, [location, setLocation]);

  return {
    status,
    user,
    error,
    refresh: loadSession,
    logout,
  };
}
