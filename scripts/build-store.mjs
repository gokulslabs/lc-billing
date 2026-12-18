import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
const npm = (...args) => execFileSync('npm', args, { stdio: 'inherit', env: process.env })
for (const dir of ['commerce', 'storefront']) npm('--prefix', dir, 'ci')
npm('--prefix', 'commerce', 'run', 'build')
npm('--prefix', 'storefront', 'run', 'build')
npm('--prefix', 'storefront', 'run', 'build:desk')
mkdirSync('public/shopfront', { recursive: true })
cpSync('storefront/dist/index.html', 'public/shopfront/index.html')
for (const dir of ['assets', 'images', 'templates']) {
  cpSync('storefront/dist/' + dir, 'public/' + dir, { recursive: true })
}
npm('run', 'build:billing')
