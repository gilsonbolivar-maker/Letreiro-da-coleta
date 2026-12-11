import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages project site: https://gilsonbolivar-maker.github.io/Letreiro-da-coleta/
  base: '/Letreiro-da-coleta/',
  plugins: [react()],
});
