/**
 * ⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED
 * Used by BOTH DBSense Business and DBSense AI.
 * Before modifying this file, WARN your teammates and confirm no one else is editing it.
 */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const appVersion =
    mode === 'business'
      ? 'business'
      : mode === 'ai'
      ? 'ai'
      : process.env.VITE_APP_VERSION || 'unified'

  return {
    envDir: '../',
    define: {
      __APP_VERSION__: JSON.stringify(appVersion)
    },
    plugins: [react()],
    server: {
      port: 3000,
      proxy: {
        '/api': {
          target: 'http://localhost:5001',
          changeOrigin: true
        }
      }
    }
  }
})
