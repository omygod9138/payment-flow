// Builds the GitHub Pages site into ./site from ./static and the compiled plans.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { PLANS, validatePlan } from '../dist/src/plans.js';

for (const p of PLANS) {
  const errors = validatePlan(p);
  if (errors.length) throw new Error(`Plan ${p.id}: ${errors.join('; ')}`);
}
rmSync('site', { recursive: true, force: true });
mkdirSync('site', { recursive: true });
cpSync('static', 'site', { recursive: true });
writeFileSync('site/plans.json', JSON.stringify(PLANS, null, 2));
writeFileSync('site/.nojekyll', '');
console.log('Built site/ with', PLANS.length, 'plans');
