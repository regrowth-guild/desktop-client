import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    build: {
      // The worker is unpacked from app.asar, so it cannot resolve packages inside it: bundle luaparse into it.
      externalizeDeps: { exclude: ['luaparse'] },
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.js'),
          worker: resolve(import.meta.dirname, 'src/worker/parser.js')
        }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.js') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    plugins: [react(), tailwindcss()]
  }
})
