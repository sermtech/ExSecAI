import fs from 'fs';
import path from 'path';

// Simple YAML frontmatter parser
function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: content };

  const frontmatterStr = match[1];
  const body = match[2];
  const frontmatter = {};

  // Simple line-by-line YAML parser
  for (const line of frontmatterStr.split('\n')) {
    const [key, ...valueParts] = line.split(':');
    if (key && key.trim()) {
      let value = valueParts.join(':').trim();
      // Handle different value types
      if (value === 'true') value = true;
      else if (value === 'false') value = false;
      else if (value === 'null') value = null;
      else if (/^\d+$/.test(value)) value = parseInt(value, 10);
      frontmatter[key.trim()] = value;
    }
  }

  return { frontmatter, body };
}

// Extract description from markdown body
function extractDescription(body) {
  // Look for ### Description section
  const match = body.match(/###\s+Description\s*\n+([\s\S]+?)(?=\n###|\n---|\n\n##|$)/);
  if (match) {
    // Get first paragraph
    const text = match[1].trim().split('\n\n')[0];
    // Remove markdown links and formatting
    return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\[(.+?)\]\(.+?\)/g, '$1').substring(0, 200);
  }
  return '';
}

// Extract pattern from frontmatter or body
function extractPattern(frontmatter, body) {
  // Check frontmatter first
  if (frontmatter.Pattern) return frontmatter.Pattern;
  if (frontmatter.pattern) return frontmatter.pattern;

  // Try to infer from body
  const bodyLower = body.toLowerCase();
  if (bodyLower.includes('sequential') || bodyLower.includes('single agent')) return 'Sequential';
  if (bodyLower.includes('parallel')) return 'Parallel';
  if (bodyLower.includes('consensus') || bodyLower.includes('voting')) return 'Consensus';
  if (bodyLower.includes('brainstorm') || bodyLower.includes('multi-agent')) return 'Brainstorm';

  return null;
}

export function loadTaskTemplates(templatesDir) {
  const categories = ['Personal', 'Work', 'Content', 'Masters'];
  const templates = [];

  for (const category of categories) {
    const categoryPath = path.join(templatesDir, category);

    if (!fs.existsSync(categoryPath)) continue;

    const files = fs.readdirSync(categoryPath).filter(f => f.endsWith('.md'));

    for (const file of files) {
      try {
        const filePath = path.join(categoryPath, file);
        const fileContent = fs.readFileSync(filePath, 'utf8');
        const { frontmatter, body } = parseFrontmatter(fileContent);

        // Extract title from filename
        const title = frontmatter.title || file.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

        templates.push({
          id: `${category.toLowerCase()}-${path.basename(file, '.md')}`,
          title,
          category,
          description: extractDescription(body),
          pattern: extractPattern(frontmatter, body),
          frontmatter,
          content: fileContent,
          fileName: file
        });
      } catch (error) {
        console.error(`Failed to parse template ${file}:`, error.message);
      }
    }
  }

  return templates;
}
