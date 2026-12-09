/**
 * Entity and relationship extraction from text chunks.
 *
 * Two modes:
 *   1. Rule-based (free, runs on every sync): regex NER, contacts matching, headings, links
 *   2. LLM-based (costs money, on-demand): delimiter-based structured extraction + gleaning
 *
 * Inspired by LightRAG's extraction pipeline (HKUDS/LightRAG).
 */

// ---- Constants ----

export const ENTITY_TYPES = [
  'Person', 'Organization', 'Location', 'Event',
  'Concept', 'Method', 'Document', 'Artifact', 'Topic',
];

export const EXTRACTION_PROMPT = `-Goal-
Given a text document, identify all entities and relationships.

-Steps-
1. Identify all entities. For each entity, extract:
- entity_name: Name of the entity (Title Case)
- entity_type: One of [{entity_types}]
- description: Comprehensive description of the entity

Format each entity as:
("entity"<|#|>entity_name<|#|>entity_type<|#|>description)

2. From the entities identified in step 1, identify all relationships. For each relationship, extract:
- source_entity: name of the source entity
- target_entity: name of the target entity
- relationship_keywords: one or more high-level keywords summarizing the nature of the relationship, comma-separated
- relationship_description: explanation of why these entities are related

Format each relationship as:
("relationship"<|#|>source_entity<|#|>target_entity<|#|>relationship_keywords<|#|>relationship_description)

3. Return output as a single list, using **<|COMPLETE|>** as the list delimiter.

-Entity Types-
{entity_types}

-Text-
{input_text}

######################
OUTPUT:`;

export const KEYWORD_EXTRACTION_PROMPT = `Given the following query, extract keywords for knowledge graph search.

Return JSON with two arrays:
- "high_level_keywords": overarching concepts, themes, or abstract ideas
- "low_level_keywords": specific entities, proper nouns, technical terms

Query: {query}

JSON:`;

// ---- Common false-positive names to exclude from regex NER ----
const NAME_BLACKLIST = new Set([
  'United States', 'New York', 'Los Angeles', 'San Francisco', 'San Diego',
  'New Jersey', 'New England', 'North America', 'South America',
  'In Summary', 'For Example', 'In Addition', 'In Conclusion', 'As Such',
  'Last Updated', 'See Also', 'Read More', 'Click Here', 'Learn More',
  'Quick Start', 'Getting Started', 'Table Of Contents',
  'Next Steps', 'Key Takeaways', 'Best Practices', 'Action Items',
  'Thank You', 'Dear Sir', 'Dear Madam', 'To Whom',
  'Mon Tue', 'Tue Wed', 'Wed Thu', 'Thu Fri', 'Fri Sat', 'Sat Sun',
  'Jan Feb', 'Mar Apr', 'Jun Jul', 'Jul Aug', 'Sep Oct', 'Nov Dec',
  'Status Pending', 'Status Completed', 'Priority High', 'Priority Low',
]);

// ---- Name Sanitization (mirrors LightRAG) ----

/**
 * Sanitize an entity name: strip quotes, title-case, collapse whitespace, truncate.
 */
export function sanitizeEntityName(name) {
  if (!name) return '';
  let s = String(name).trim();
  // Strip surrounding quotes
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  // Collapse whitespace
  s = s.replace(/\s+/g, ' ').trim();
  // Title case
  s = s.replace(/\w\S*/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  // Truncate
  if (s.length > 256) s = s.slice(0, 256);
  return s;
}

/**
 * Normalize a display name into a stable entity ID.
 * Lowercase, replace non-alphanumeric with underscore, collapse, strip edges.
 */
export function normalizeEntityId(name) {
  if (!name) return '';
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Resolve a display name from a relationship endpoint, checking multiple field names.
 */
export function resolveRelEndpoint(r, side) {
  if (side === 'source') return r.source_name || r.source || r.source_entity || '?';
  return r.target_name || r.target || r.target_entity || '?';
}

// ---- Delimiter Output Parsing (LightRAG-style) ----

/**
 * Parse LLM output using <|#|> delimiters and <|COMPLETE|> separators.
 * Returns { entities: [...], relationships: [...] }.
 */
export function parseDelimiterOutput(output) {
  const entities = [];
  const relationships = [];

  if (!output || !output.trim()) return { entities, relationships };

  const items = output.split('<|COMPLETE|>');

  for (const raw of items) {
    const item = raw.trim();
    if (!item) continue;

    // Strip outer parens if present
    let inner = item;
    if (inner.startsWith('(') && inner.endsWith(')')) {
      inner = inner.slice(1, -1);
    }
    // Also handle ("..." pattern
    if (inner.startsWith('("') || inner.startsWith("('")) {
      inner = inner.slice(1);
    }
    if (inner.endsWith('"') || inner.endsWith("'")) {
      inner = inner.slice(0, -1);
    }

    const parts = inner.split('<|#|>').map(p => p.trim());
    if (parts.length < 3) continue;

    const kind = parts[0].replace(/^["']|["']$/g, '').toLowerCase().trim();

    if (kind === 'entity' && parts.length >= 4) {
      entities.push({
        entity_name: sanitizeEntityName(parts[1]),
        entity_type: parts[2].toLowerCase().replace(/\s+/g, '_').trim(),
        description: parts[3].trim(),
      });
    } else if (kind === 'relationship' && parts.length >= 5) {
      // Sort keywords alphabetically, deduplicate
      const kws = parts[3]
        .split(',')
        .map(k => k.trim().toLowerCase())
        .filter(Boolean);
      const sortedKws = [...new Set(kws)].sort().join(', ');

      relationships.push({
        source_entity: sanitizeEntityName(parts[1]),
        target_entity: sanitizeEntityName(parts[2]),
        keywords: sortedKws,
        description: parts[4].trim(),
      });
    }
  }

  return { entities, relationships };
}

// ---- Rule-Based Extraction ----

/**
 * Extract entities and relationships from a text chunk using rule-based patterns.
 *
 * @param {string} text - The chunk text
 * @param {string} source - Relative file path (e.g. "knowledge/health/brain-health.md")
 * @param {Array<{Name:string, name?:string, Role?:string, Relationship?:string, Organization?:string, Church?:string}>} contacts - Parsed contacts.csv rows
 * @returns {{ entities: Array, relationships: Array }}
 */
export function extractRuleBased(text, source, contacts = []) {
  const entityMap = new Map(); // entity_id -> entity object
  const relationships = [];

  // Helper: add or increment entity
  function addEntity(name, type, description = '') {
    const id = normalizeEntityId(name);
    if (!id) return null;
    if (entityMap.has(id)) {
      entityMap.get(id).mention_count += 1;
      return entityMap.get(id);
    }
    const entity = {
      entity_id: id,
      entity_name: name,
      entity_type: type,
      description: description || '',
      sources: [source],
      mention_count: 1,
      extraction_method: 'rule',
    };
    entityMap.set(id, entity);
    return entity;
  }

  // Helper: add relationship
  function addRelationship(srcName, tgtName, keywords, description = '') {
    const srcId = normalizeEntityId(srcName);
    const tgtId = normalizeEntityId(tgtName);
    if (!srcId || !tgtId || srcId === tgtId) return;

    // Normalize edge direction (undirected -- sorted pair)
    const [sortedSrc, sortedTgt] = [srcName, tgtName].sort();

    // Derive edge_type from the first keyword (keywords are already semantic types)
    const edgeType = keywords.split(',')[0].trim() || 'co_occurs';

    relationships.push({
      source_entity: sortedSrc,
      target_entity: sortedTgt,
      keywords,
      description,
      weight: 1.0,
      source_file: source,
      edge_type: edgeType,
      extraction_method: 'rule',
    });
  }

  // 1. Document entity
  addEntity(source, 'document', `Memory file: ${source}`);

  // 2. Topic entities from directory path
  const pathParts = source.replace(/\\/g, '/').split('/');
  // Skip the filename, extract directory names as topics
  const dirs = pathParts.slice(0, -1).filter(d => d && d !== '.' && d !== '..');
  const topicEntities = [];
  for (const dir of dirs) {
    const topicName = sanitizeEntityName(dir.replace(/[-_]/g, ' '));
    if (topicName && topicName.length > 1) {
      const e = addEntity(topicName, 'topic', `Topic derived from directory: ${dir}`);
      if (e) topicEntities.push(e);
    }
  }

  // Create subtopic_of relationships for nested directories
  for (let i = 1; i < topicEntities.length; i++) {
    addRelationship(
      topicEntities[i].entity_name,
      topicEntities[i - 1].entity_name,
      'subtopic_of',
      `${topicEntities[i].entity_name} is a subtopic of ${topicEntities[i - 1].entity_name}`
    );
  }

  // 3. Heading entities
  const headingRegex = /^#{1,4}\s+(.+)$/gm;
  let match;
  while ((match = headingRegex.exec(text)) !== null) {
    const heading = match[1].trim();
    if (heading.length > 2 && heading.length < 100) {
      addEntity(sanitizeEntityName(heading), 'topic', `Heading from ${source}`);
    }
  }

  // 4. Contact names (person entities)
  const contactEntities = [];
  for (const contact of contacts) {
    const name = contact.Name || contact.name;
    if (!name) continue;
    // Check if contact name appears in text (case-insensitive)
    if (text.toLowerCase().includes(name.toLowerCase())) {
      const desc = [contact.Role, contact.Relationship].filter(Boolean).join(', ');
      const e = addEntity(name, 'person', desc);
      if (e) contactEntities.push(e);

      // If contact has an organization, add it
      const org = contact.Organization || contact.Church || contact.Relationship;
      if (org && org.length > 1) {
        addEntity(sanitizeEntityName(org), 'organization', `Organization from contacts`);
      }
    }
  }

  // 5. Capitalized multi-word names (regex NER)
  const nameRegex = /\b([A-Z][a-z]+(?:\s+[A-Z]\.?\s*)?(?:\s+[A-Z][a-z]+)+)\b/g;
  while ((match = nameRegex.exec(text)) !== null) {
    const candidate = match[1].trim();
    // Skip if it's in the blacklist
    if (NAME_BLACKLIST.has(candidate)) continue;
    // Skip if too short or too long
    if (candidate.length < 4 || candidate.length > 60) continue;
    // Skip if it's already a contact (avoid double-counting)
    const candidateId = normalizeEntityId(candidate);
    if (!entityMap.has(candidateId)) {
      addEntity(candidate, 'person', `Name extracted from ${source}`);
    } else {
      // Increment mention count
      entityMap.get(candidateId).mention_count += 1;
    }
  }

  // 6. Markdown link references
  const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
  while ((match = linkRegex.exec(text)) !== null) {
    const linkText = match[1];
    const linkTarget = match[2];
    // Only create references for internal links (no http)
    if (!linkTarget.startsWith('http') && !linkTarget.startsWith('#')) {
      addRelationship(source, linkTarget, 'references', `${source} references ${linkTarget}: "${linkText}"`);
    }
  }

  // 7. Co-occurrence relationships (entities in the same chunk)
  const allEntities = [...entityMap.values()];
  // Only create co-occurrence for non-document, non-topic entities (to avoid noise)
  const meaningfulEntities = allEntities.filter(
    e => e.entity_type !== 'document' && e.mention_count > 0
  );
  for (let i = 0; i < meaningfulEntities.length; i++) {
    for (let j = i + 1; j < meaningfulEntities.length; j++) {
      const a = meaningfulEntities[i];
      const b = meaningfulEntities[j];
      // Skip co-occurrence between two topics from the same directory path
      if (a.entity_type === 'topic' && b.entity_type === 'topic') continue;
      addRelationship(a.entity_name, b.entity_name, 'co_occurs',
        `${a.entity_name} and ${b.entity_name} co-occur in ${source}`);
    }
  }

  return {
    entities: [...entityMap.values()],
    relationships,
  };
}

// ---- LLM Extraction Helpers ----

/**
 * Build the extraction prompt for a text chunk.
 */
export function buildExtractionPrompt(text, entityTypes = ENTITY_TYPES) {
  return EXTRACTION_PROMPT
    .replace('{entity_types}', entityTypes.join(', '))
    .replace('{input_text}', text);
}

/**
 * Build the keyword extraction prompt for a query.
 */
export function buildKeywordPrompt(query) {
  return KEYWORD_EXTRACTION_PROMPT.replace('{query}', query);
}
