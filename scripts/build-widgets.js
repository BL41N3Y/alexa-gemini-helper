#!/usr/bin/env node
// Writes the Echo Show home-screen widget package into each skill package and
// turns on the interfaces widgets need in skill.json:
//   node scripts/build-widgets.js
// Then import the skill package with SMAPI (see README) and rebuild the model.
const fs = require('fs');
const path = require('path');

const SKILLS = [
  { dir: 'skill-package', slug: 'gemini', name: 'Gemini Assistant', invocation: 'gemini assistant', provider: 'gemini' },
  { dir: 'skill-package-local', slug: 'local', name: 'Local Assistant', invocation: 'local assistant', provider: 'llama' },
];

const root = path.join(__dirname, '..');
const write = (f, obj) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
};

for (const s of SKILLS) {
  process.env.PROVIDER = s.provider;
  process.env.SKILL_SLUG = s.slug;
  for (const m of ['../src/brain', '../src/widget', '../src/gemini', '../src/llama', '../src/settings']) {
    try { delete require.cache[require.resolve(m)]; } catch { /* not loaded */ }
  }
  const widget = require('../src/widget');
  const skillFile = path.join(root, s.dir, 'skill.json');
  const skill = JSON.parse(fs.readFileSync(skillFile, 'utf8'));
  const locales = Object.keys(skill.manifest.publishingInformation.locales);
  const summary = `Your last ${s.name} question and answer. Tap to ask another.`;
  const id = widget.packageId(s.slug);
  const pkg = path.join(root, s.dir, 'dataStorePackages', id);
  fs.rmSync(pkg, { recursive: true, force: true });
  write(path.join(pkg, 'manifest.json'), widget.widgetManifest(s.slug, s.name, summary, locales));
  write(path.join(pkg, 'presentations', 'default.tpl'), {
    type: 'APL_PRESENTATION', documentUrl: 'documents/document.json', datasourceUrl: 'datasources/default.json',
  });
  write(path.join(pkg, 'documents', 'document.json'), widget.widgetDoc(s.slug));
  write(path.join(pkg, 'datasources', 'default.json'), widget.widgetDatasource(s.slug, s.name, s.invocation));

  const ifaces = skill.manifest.apis.custom.interfaces
    .filter((i) => !['ALEXA_DATASTORE_PACKAGEMANAGER', 'ALEXA_DATA_STORE', 'ALEXA_EXTENSION'].includes(i.type));
  ifaces.push(
    { type: 'ALEXA_DATASTORE_PACKAGEMANAGER', packages: [{ id }] },
    { type: 'ALEXA_DATA_STORE' },
    { type: 'ALEXA_EXTENSION', requestedExtensions: [{ uri: 'alexaext:datastore:10' }] },
  );
  skill.manifest.apis.custom.interfaces = ifaces;
  write(skillFile, skill);
  console.log(`${s.dir}: widget package ${id} (${locales.join(', ')})`);
}
