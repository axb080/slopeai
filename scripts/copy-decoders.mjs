import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) {
    console.warn(`[copy-decoders] Source directory missing: ${src}`);
    return false;
  }
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count++;
    }
  }
  console.log(`[copy-decoders] Copied ${count} files from ${path.relative(root, src)} -> ${path.relative(root, dest)}`);
  return true;
}

const dracoSrc = path.join(root, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco', 'gltf');
const dracoDest = path.join(root, 'public', 'draco');
const basisSrc = path.join(root, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'basis');
const basisDest = path.join(root, 'public', 'basis');

copyDir(dracoSrc, dracoDest);
copyDir(basisSrc, basisDest);
