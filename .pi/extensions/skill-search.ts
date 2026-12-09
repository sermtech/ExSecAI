/**
 * skill-search extension (PoC)
 *
 * Replaces pi's "preload all 114 skill descriptions" (~12.7K tok/call) with a
 * single on-demand `search_skills` tool (rung-1 tool-retrieval / RAG-MCP pattern).
 *
 * Run pi with `--no-skills` so the big <available_skills> block is gone; this
 * extension self-builds a catalog from disk and exposes one tool the model calls
 * to retrieve only the relevant skill metadata, then `read`s the chosen SKILL.md.
 *
 * Install: this file lives in <project>/.pi/extensions/ (auto-discovered).
 */
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

interface SkillEntry {
	name: string;
	description: string;
	location: string;
}

const SEARCH_PARAMS = Type.Object({
	query: Type.String({
		description: "What you need a skill for, in a few keywords (e.g. 'generate pdf', 'reddit scrape', 'resume').",
	}),
	limit: Type.Optional(
		Type.Number({ description: "Max skills to return (default 5).", minimum: 1, maximum: 20 }),
	),
});

function parseFrontmatter(md: string): { name?: string; description?: string } {
	// Only look at the leading frontmatter block.
	const head = md.slice(0, 4000);
	const nameM = head.match(/^name:\s*(.+)$/m);
	const descM = head.match(/^description:\s*(.+)$/m);
	const strip = (s?: string) => {
		if (!s) return undefined;
		let v = s.trim();
		if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
			v = v.slice(1, -1);
		}
		return v.trim();
	};
	return { name: strip(nameM?.[1]), description: strip(descM?.[1]) };
}

function walkForSkillFiles(root: string, out: string[], depth = 0): void {
	if (depth > 4) return;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		if (e.name === "node_modules" || e.name.startsWith(".git")) continue;
		const p = path.join(root, e.name);
		if (e.isDirectory()) {
			walkForSkillFiles(p, out, depth + 1);
		} else if (e.isFile() && e.name === "SKILL.md") {
			out.push(p);
		}
	}
}

function buildCatalog(roots: string[]): SkillEntry[] {
	const files: string[] = [];
	for (const r of roots) walkForSkillFiles(r, files);
	const byName = new Map<string, SkillEntry>();
	for (const f of files) {
		let md: string;
		try {
			md = fs.readFileSync(f, "utf8");
		} catch {
			continue;
		}
		const fm = parseFrontmatter(md);
		const name = fm.name || path.basename(path.dirname(f));
		const description = fm.description || "(no description)";
		// De-dupe by skill name; first one wins (global before project order).
		if (!byName.has(name)) byName.set(name, { name, description, location: f });
	}
	return Array.from(byName.values());
}

function tokenize(s: string): string[] {
	return s
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((t) => t.length > 1);
}

function score(entry: SkillEntry, terms: string[], rawQuery: string): number {
	const name = entry.name.toLowerCase();
	const desc = entry.description.toLowerCase();
	let s = 0;
	for (const t of terms) {
		if (name.includes(t)) s += 3;
		if (desc.includes(t)) s += 1;
	}
	// Phrase bonus.
	if (rawQuery.length > 2 && desc.includes(rawQuery.toLowerCase())) s += 2;
	return s;
}

export default function skillSearchExtension(pi: ExtensionAPI) {
	const roots = [
		path.join(os.homedir(), ".pi", "agent", "skills"),
		path.join(process.cwd(), ".pi", "skills"),
	];
	const catalog = buildCatalog(roots);

	pi.registerTool({
		name: "search_skills",
		label: "Search Skills",
		description:
			`Search the installed skill catalog (${catalog.length} skills) for specialized instructions ` +
			"that match the current task, and return the best matches with their file locations. " +
			"Skills are NOT preloaded — call this whenever a task might benefit from a specialized " +
			"capability (PDF/image/video generation, web scraping, research, writing, design systems, " +
			"data tools, etc.), then use the `read` tool on the returned location to load the skill's full instructions.",
		promptSnippet: "Search the skill catalog FIRST for any specialized task, then read the matching SKILL.md.",
		promptGuidelines: [
			"Skills are NOT preloaded. ALWAYS call search_skills FIRST when a task may match a specialized capability (PDF/image/video generation, web scraping, research, writing, design systems, data tools, etc.) BEFORE using read/bash/edit/write.",
			"If a relevant skill is returned, read its location file and follow it before proceeding.",
			"If nothing scores well, proceed with the built-in tools.",
		],
		parameters: SEARCH_PARAMS,
		async execute(_toolCallId: string, params: { query: string; limit?: number }) {
			const terms = tokenize(params.query || "");
			const limit = Math.max(1, Math.min(20, params.limit ?? 5));
			const ranked = catalog
				.map((e) => ({ e, s: score(e, terms, params.query || "") }))
				.filter((r) => r.s > 0)
				.sort((a, b) => b.s - a.s)
				.slice(0, limit);

			if (ranked.length === 0) {
				return {
					content: [
						{
							type: "text" as const,
							text:
								`No installed skill matched "${params.query}". ` +
								`(${catalog.length} skills indexed.) Proceed with built-in tools.`,
						},
					],
					details: { query: params.query, matches: 0, indexed: catalog.length },
				};
			}

			const lines = ranked.map(
				(r) => `- ${r.e.name}: ${r.e.description}\n  location: ${r.e.location}`,
			);
			return {
				content: [
					{
						type: "text" as const,
						text:
							`Top ${ranked.length} skill(s) for "${params.query}". ` +
							"Use the read tool on a location to load full instructions:\n\n" +
							lines.join("\n"),
					},
				],
				details: {
					query: params.query,
					indexed: catalog.length,
					matches: ranked.map((r) => ({ name: r.e.name, location: r.e.location, score: r.s })),
				},
			};
		},
	});
}
