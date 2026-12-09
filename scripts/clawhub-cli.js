#!/usr/bin/env node
/**
 * ClawHub CLI - Search, install, and manage skills from ClawHub registries.
 *
 * Usage:
 *   node scripts/clawhub-cli.js search "query"          Search for skills
 *   node scripts/clawhub-cli.js browse [--sort trending] Browse skills
 *   node scripts/clawhub-cli.js install <slug>           Install a skill
 *   node scripts/clawhub-cli.js uninstall <slug>         Uninstall a skill
 *   node scripts/clawhub-cli.js update <slug>            Update a skill
 *   node scripts/clawhub-cli.js update --all             Update all skills
 *   node scripts/clawhub-cli.js list                     List installed skills
 *   node scripts/clawhub-cli.js info <slug>              Show skill details
 *   node scripts/clawhub-cli.js updates                  Check for updates
 *
 * Options:
 *   --registry <clawhub|clawhub-core>  Registry to use (default: clawhub)
 *   --sort <trending|updated|downloads|stars>  Sort order for browse
 *   --limit <n>                        Number of results (default: 20)
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { ClawHubService } from './dashboard/server/lib/clawhub-service.js';
import { resolveDataRoot } from './core/data-root.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CODE_ROOT = path.resolve(__dirname, '..');            // repo: skills live here
const DATA_ROOT = resolveDataRoot({ codeRoot: CODE_ROOT }); // user data/config
const SKILLS_DIR = path.join(CODE_ROOT, '.pi', 'skills');
const CONFIG_DIR = path.join(DATA_ROOT, 'CONFIG');

const service = new ClawHubService(CODE_ROOT, SKILLS_DIR, CONFIG_DIR);

// Parse args
const args = process.argv.slice(2);
const cmd = args[0];
const flags = {};
const flagValueIndices = new Set();
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--') && args[i] !== '--all') {
    flags[args[i].slice(2)] = args[i + 1] || true;
    flagValueIndices.add(i + 1);
    i++;
  } else if (args[i] === '--all') {
    flags.all = true;
  }
}
const positional = args.filter((a, i) => !a.startsWith('--') && !flagValueIndices.has(i));

const registry = flags.registry || 'clawhub';
const limit = parseInt(flags.limit || '20', 10);
const sort = flags.sort || 'trending';

function padEnd(str, len) {
  return String(str ?? '').slice(0, len).padEnd(len);
}

function formatCount(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

function printSkillsTable(skills) {
  console.log(`  ${padEnd('SLUG', 30)} ${padEnd('VERSION', 10)} ${padEnd('STARS', 8)} ${padEnd('DOWNLOADS', 12)} DESCRIPTION`);
  console.log(`  ${'-'.repeat(90)}`);
  for (const s of skills) {
    const installed = service.isInstalled(s.slug) ? ' [installed]' : '';
    console.log(
      `  ${padEnd(s.slug, 30)} ${padEnd(s.latestVersion || '-', 10)} ${padEnd(formatCount(s.stars), 8)} ${padEnd(formatCount(s.downloadCount), 12)} ${(s.description || '').slice(0, 50)}${installed}`
    );
  }
}

async function main() {
  switch (cmd) {
    case 'search': {
      const query = positional.slice(1).join(' ');
      if (!query) {
        console.error('Usage: clawhub-cli search "query"');
        process.exit(1);
      }
      console.log(`Searching ${registry} for "${query}"...\n`);
      const result = await service.search(query, limit, registry);
      if (result.skills.length === 0) {
        console.log('No skills found.');
        return;
      }
      console.log(`Found ${result.skills.length} skills:\n`);
      printSkillsTable(result.skills);
      break;
    }

    case 'browse': {
      console.log(`Browsing ${registry} (sort: ${sort})...\n`);
      const result = await service.browse({ limit, sort, registry });
      if (result.skills.length === 0) {
        console.log('No skills found.');
        return;
      }
      printSkillsTable(result.skills);
      break;
    }

    case 'install': {
      const slug = positional[1];
      if (!slug) {
        console.error('Usage: clawhub-cli install <slug>');
        process.exit(1);
      }
      console.log(`Installing "${slug}" from ${registry}...`);
      const result = await service.installSkill(slug, null, registry);
      console.log(`Installed "${result.skill.name}" v${result.skill.version} to .pi/skills/${slug}/`);
      break;
    }

    case 'uninstall': {
      const slug = positional[1];
      if (!slug) {
        console.error('Usage: clawhub-cli uninstall <slug>');
        process.exit(1);
      }
      console.log(`Uninstalling "${slug}"...`);
      await service.uninstallSkill(slug);
      console.log(`Uninstalled "${slug}".`);
      break;
    }

    case 'update': {
      if (flags.all) {
        console.log('Checking for updates...');
        const updates = await service.checkUpdates();
        if (updates.length === 0) {
          console.log('All skills are up to date.');
          return;
        }
        console.log(`Found ${updates.length} update(s):\n`);
        for (const u of updates) {
          console.log(`  Updating ${u.slug}: ${u.installed} -> ${u.latest}...`);
          await service.updateSkill(u.slug, u.latest);
          console.log(`  Updated ${u.slug} to v${u.latest}`);
        }
        console.log('\nAll skills updated.');
      } else {
        const slug = positional[1];
        if (!slug) {
          console.error('Usage: clawhub-cli update <slug> or clawhub-cli update --all');
          process.exit(1);
        }
        console.log(`Updating "${slug}"...`);
        const result = await service.updateSkill(slug);
        console.log(`Updated "${slug}" to v${result.skill.version}`);
      }
      break;
    }

    case 'list': {
      const skills = service.getInstalledSkills();
      if (skills.length === 0) {
        console.log('No registry skills installed.');
        return;
      }
      console.log(`Installed registry skills (${skills.length}):\n`);
      console.log(`  ${padEnd('SLUG', 30)} ${padEnd('VERSION', 10)} ${padEnd('REGISTRY', 15)} INSTALLED`);
      console.log(`  ${'-'.repeat(75)}`);
      for (const s of skills) {
        console.log(
          `  ${padEnd(s.slug, 30)} ${padEnd(s.version, 10)} ${padEnd(s.registry, 15)} ${new Date(s.installedAt).toLocaleDateString()}`
        );
      }
      break;
    }

    case 'info': {
      const slug = positional[1];
      if (!slug) {
        console.error('Usage: clawhub-cli info <slug>');
        process.exit(1);
      }
      const details = await service.getSkillDetails(slug, registry);
      console.log(`\n  Name:        ${details.name}`);
      console.log(`  Slug:        ${details.slug}`);
      console.log(`  Author:      ${details.author || 'unknown'}`);
      console.log(`  Version:     ${details.latestVersion || '-'}`);
      console.log(`  Stars:       ${details.stars || 0}`);
      console.log(`  Downloads:   ${details.downloadCount || 0}`);
      console.log(`  Registry:    ${details.registry}`);
      console.log(`  Installed:   ${details.installed ? 'yes (v' + details.installedVersion + ')' : 'no'}`);
      if (details.tags?.length) console.log(`  Tags:        ${details.tags.join(', ')}`);
      if (details.description) console.log(`  Description: ${details.description}`);
      console.log('');
      break;
    }

    case 'updates': {
      console.log('Checking for updates...');
      const updates = await service.checkUpdates();
      if (updates.length === 0) {
        console.log('All skills are up to date.');
        return;
      }
      console.log(`\n  ${updates.length} update(s) available:\n`);
      for (const u of updates) {
        console.log(`  ${padEnd(u.slug, 30)} ${u.installed} -> ${u.latest}`);
      }
      console.log('\n  Run: clawhub-cli update --all');
      break;
    }

    default:
      console.log('ClawHub CLI - Search, install, and manage skills from ClawHub registries.\n');
      console.log('Commands:');
      console.log('  search "query"          Search for skills');
      console.log('  browse                  Browse skills');
      console.log('  install <slug>          Install a skill');
      console.log('  uninstall <slug>        Uninstall a skill');
      console.log('  update <slug|--all>     Update skill(s)');
      console.log('  list                    List installed skills');
      console.log('  info <slug>             Show skill details');
      console.log('  updates                 Check for updates');
      console.log('\nOptions:');
      console.log('  --registry <clawhub|clawhub-core>  Registry (default: clawhub)');
      console.log('  --sort <trending|updated|downloads|stars>  Browse sort');
      console.log('  --limit <n>             Result count (default: 20)');
      break;
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
