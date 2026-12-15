import axios from 'axios'
import { useAuthStore } from '@/stores/authStore'

const baseURL = `${import.meta.env.VITE_API_URL ?? ''}/api/v1`

export const api = axios.create({ baseURL })

api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token
  if (token) {
    config.headers = config.headers ?? {}
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

api.interceptors.response.use(
  (response) => {
    // API wraps every payload as { success: true, data: ... } — unwrap it here
    // so callers can keep treating response.data as the payload itself.
    if (response.data && typeof response.data === 'object' && response.data.success === true && 'data' in response.data) {
      response.data = response.data.data
    }
    return response
  },
  (error) => {
    if (error?.response?.status === 403 && error.response.data?.code === 'SUBSCRIPTION_EXPIRED_READ_ONLY' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('subscription-expired'))
    }
    if (error?.response?.status === 401) {
      useAuthStore.getState().logout()
      // Only bounce authenticated areas to /login; public pages (auth flows, /i/, /m/) handle 401 themselves.
      const path = typeof window !== 'undefined' ? window.location.pathname : ''
      if (/^\/(app|super-admin|onboarding)(\/|$)/.test(path)) {
        window.location.href = '/login'
      }
    }
    return Promise.reject(error)
  }
)

// ---------- Client errors ----------
const REPEAT_MS = 30_000
const recentReports = new Map<string, number>()

export const clientErrorsApi = {
  /** Never throws. The same error is sent at most once in 30 seconds. */
  report: (payload: { message: string; stack?: string; url?: string; type?: string; componentStack?: string | null }) => {
    const now = Date.now()
    for (const [key, at] of recentReports) if (now - at >= REPEAT_MS) recentReports.delete(key)
    const key = `${payload.message}::${payload.stack?.slice(0, 200) ?? ''}`
    if (recentReports.has(key)) return Promise.resolve(undefined)
    recentReports.set(key, now)
    return api.post('/client-errors', payload).catch(() => undefined)
  },
}
