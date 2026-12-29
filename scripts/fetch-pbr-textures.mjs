import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const OUT_DIR = path.resolve(process.cwd(), 'public', 'textures');
const UA = 'WorldDrive3D/1.0 (https://github.com/axb080/slopeai)';

const TEXTURE_JOBS = [
  { id: 'asphalt_02', maps: [{ src: 'Diffuse', out: 'asphalt_diff.jpg' }, { src: 'nor_gl', out: 'asphalt_nor.jpg' }, { src: 'Rough', out: 'asphalt_rough.jpg' }] },
  { id: 'concrete_pavers', maps: [{ src: 'Diffuse', out: 'sidewalk_diff.jpg' }, { src: 'nor_gl', out: 'sidewalk_nor.jpg' }] },
  { id: 'leafy_grass', maps: [{ src: 'Diffuse', out: 'grass_diff.jpg' }, { src: 'nor_gl', out: 'grass_nor.jpg' }] },
  { id: 'cobblestone_02', maps: [{ src: 'Diffuse', out: 'cobble_diff.jpg' }, { src: 'nor_gl', out: 'cobble_nor.jpg' }] },
  { id: 'brown_mud_dry', maps: [{ src: 'Diffuse', out: 'farmland_diff.jpg' }, { src: 'nor_gl', out: 'farmland_nor.jpg' }] },
  { id: 'concrete_wall_005', maps: [{ src: 'Diffuse', out: 'concrete_diff.jpg' }, { src: 'nor_gl', out: 'concrete_nor.jpg' }] },
  { id: 'painted_plaster_wall', maps: [{ src: 'Diffuse', out: 'plaster_diff.jpg' }, { src: 'nor_gl', out: 'plaster_nor.jpg' }] },
  { id: 'clay_roof_tiles', maps: [{ src: 'Diffuse', out: 'roof_clay_diff.jpg' }, { src: 'nor_gl', out: 'roof_clay_nor.jpg' }] },
  { id: 'grey_roof_tiles', maps: [{ src: 'Diffuse', out: 'roof_slate_diff.jpg' }, { src: 'nor_gl', out: 'roof_slate_nor.jpg' }] },
  { id: 'corrugated_iron_02', maps: [{ src: 'Diffuse', out: 'metal_diff.jpg' }, { src: 'nor_gl', out: 'metal_nor.jpg' }] },
  { id: 'bark_brown_02', maps: [{ src: 'Diffuse', out: 'bark_diff.jpg' }, { src: 'nor_gl', out: 'bark_nor.jpg' }] },
  { id: 'gravel_concrete', maps: [{ src: 'Diffuse', out: 'gravel_diff.jpg' }, { src: 'nor_gl', out: 'gravel_nor.jpg' }] },
];

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(destPath, buf);
  return buf.length;
}

async function resizeJpgsWindows(dir, targetSize = 768, quality = 82) {
  const psScript = `
Add-Type -AssemblyName System.Drawing
$files = Get-ChildItem -Path '${dir.replace(/'/g, "''")}' -Filter '*.jpg'
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${quality})
foreach ($f in $files) {
  $srcBytes = [System.IO.File]::ReadAllBytes($f.FullName)
  $ms = New-Object System.IO.MemoryStream(,$srcBytes)
  $img = [System.Drawing.Image]::FromStream($ms)
  $bmp = New-Object System.Drawing.Bitmap(${targetSize}, ${targetSize})
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($img, 0, 0, ${targetSize}, ${targetSize})
  $g.Dispose()
  $img.Dispose()
  $ms.Dispose()
  $bmp.Save($f.FullName, $codec, $ep)
  $bmp.Dispose()
}
`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], { maxBuffer: 4 * 1024 * 1024 });
}

async function main() {
  const onlyArg = process.argv[2];
  await fs.mkdir(OUT_DIR, { recursive: true });
  let totalRaw = 0;

  const jobs = onlyArg ? TEXTURE_JOBS.filter((j) => j.id === onlyArg || j.maps.some((m) => m.out.includes(onlyArg))) : TEXTURE_JOBS;
  for (const job of jobs) {
    const files = await fetchJson(`https://api.polyhaven.com/files/${job.id}`);
    for (const m of job.maps) {
      const entry = files[m.src]?.['1k']?.jpg;
      if (!entry?.url) throw new Error(`Missing 1k jpg for ${job.id}.${m.src}`);
      const dest = path.join(OUT_DIR, m.out);
      const sz = await downloadFile(entry.url, dest);
      totalRaw += sz;
      console.log(`Downloaded ${m.out} (${Math.round(sz / 1024)} KB)`);
    }
  }

  console.log(`Raw total: ${(totalRaw / (1024 * 1024)).toFixed(2)} MB — resizing to 768x768 Q=82...`);
  if (process.platform === 'win32') {
    await resizeJpgsWindows(OUT_DIR, 768, 82);
  }

  const finalFiles = await fs.readdir(OUT_DIR);
  let totalFinal = 0;
  for (const f of finalFiles) {
    const st = await fs.stat(path.join(OUT_DIR, f));
    totalFinal += st.size;
  }
  console.log(`Optimized total: ${(totalFinal / (1024 * 1024)).toFixed(2)} MB across ${finalFiles.length} files.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
