const fs = require('node:fs/promises');
const path = require('node:path');

const addonPath = path.join(__dirname, '.real-site', 'bug11-startup-addon');

async function prepareStartupProbe(destination = addonPath, traceCalls = false) {
  const source = await fs.readFile(path.join(__dirname, 'bug11-scroll-probe.js'), 'utf8');
  await fs.mkdir(destination, { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'Youtube_mod BUG-11 Startup Probe',
    version: '1.0.0',
    content_scripts: [{
      matches: ['https://www.youtube.com/watch*', 'https://youtube.com/watch*'],
      js: ['startup.js'],
      run_at: 'document_start',
      world: 'MAIN',
    }],
  };
  await fs.writeFile(path.join(destination, 'startup.js'), source + '\n' +
    'if (location.pathname === "/watch" && /^[\\w-]{11}$/.test(new URL(location.href).searchParams.get("v") ?? "")) globalThis.youtubeModBug11.start(' + JSON.stringify({
      documentStart: true, durationMs: 15000, traceCalls,
    }) + ');\n');
  await fs.writeFile(path.join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--trace-calls')) {
    console.error('Usage: node e2e/bug11-startup-probe.js [--trace-calls]');
    process.exitCode = 1;
  } else {
    prepareStartupProbe(addonPath, args.includes('--trace-calls')).then(() => console.log(addonPath)).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { prepareStartupProbe };
