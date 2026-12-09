/**
 * Entity and relationship resolution/merging.
 *
 * Mirrors LightRAG's _merge_nodes_then_upsert / _merge_edges_then_upsert:
 *   - Same-name entities merged (Counter-vote type, accumulate descriptions)
 *   - Same edge-pair relationships merged (union keywords, sum weights)
 *   - Descriptions flagged for LLM summarization when count >= 8
 */

const SEP = '<SEP>';
const SUMMARIZE_THRESHOLD = 8;

/**
 * Accumulate unique descriptions from a group of objects with a `description` field.
 * Returns { description, needsSummarization }.
 */
function accumulateDescriptions(group) {
  const seen = new Set();
  const descs = [];
  for (const item of group) {
    const d = (item.description || '').trim();
    if (d && !seen.has(d)) {
      seen.add(d);
      descs.push(d);
    }
  }
  return {
    description: descs.length <= 1 ? (descs[0] || '') : descs.join(` ${SEP} `),
    needsSummarization: descs.length >= SUMMARIZE_THRESHOLD,
  };
}

/**
 * Normalize an edge key for undirected edges.
 * Returns "lower_a||lower_b" with alphabetical ordering.
 */
export function normalizeEdgeKey(src, tgt) {
  const a = String(src).toLowerCase();
  const b = String(tgt).toLowerCase();
  return a < b ? `${a}||${b}` : `${b}||${a}`;
}

/**
 * Merge an array of entity objects by entity_id.
 *
 * For entities with the same entity_id:
 *   - entity_type: Counter-vote (most common wins)
 *   - description: Accumulate unique descriptions with <SEP>; flag for summarization at >= 8
 *   - sources: Union
 *   - mention_count: Sum
 *   - extraction_method: "llm" if any is "llm", else "rule"
 *
 * @param {Array} entities
 * @returns {Array} Merged entities (new array, original untouched)
 */
export function mergeEntities(entities) {
  if (!entities || entities.length === 0) return [];

  const groups = new Map(); // entity_id -> array of entities

  for (const e of entities) {
    const id = e.entity_id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(e);
  }

  const result = [];

  for (const [id, group] of groups) {
    if (group.length === 1) {
      result.push({ ...group[0] });
      continue;
    }

    // Counter-vote for type
    const typeCounts = new Map();
    for (const e of group) {
      typeCounts.set(e.entity_type, (typeCounts.get(e.entity_type) || 0) + 1);
    }
    let bestType = group[0].entity_type;
    let bestCount = 0;
    for (const [type, count] of typeCounts) {
      if (count > bestCount) {
        bestType = type;
        bestCount = count;
      }
    }

    // Accumulate unique descriptions
    const { description, needsSummarization } = accumulateDescriptions(group);

    // Union sources
    const sourceSet = new Set();
    for (const e of group) {
      if (Array.isArray(e.sources)) {
        for (const s of e.sources) sourceSet.add(s);
      }
    }

    // Sum mention counts
    let mentionCount = 0;
    for (const e of group) {
      mentionCount += e.mention_count || 0;
    }

    // Promote extraction method
    const hasLlm = group.some(e => e.extraction_method === 'llm');

    // Use the first entity's name (they should all be the same for same id)
    const merged = {
      entity_id: id,
      entity_name: group[0].entity_name,
      entity_type: bestType,
      description,
      sources: [...sourceSet],
      mention_count: mentionCount,
      extraction_method: hasLlm ? 'llm' : 'rule',
    };

    if (needsSummarization) {
      merged._needsSummarization = true;
    }

    result.push(merged);
  }

  return result;
}

/**
 * Merge manually-edited records back into extracted records after a rebuild.
 * Manual records win on entity_type and description conflicts.
 * mention_count is summed; sources are unioned.
 *
 * @param {Array} manualEntities - Entities with extraction_method === 'manual'
 * @param {Array} extractedEntities - Freshly extracted entities
 * @returns {Array} Merged entities
 */
export function mergeManualWithExtracted(manualEntities, extractedEntities) {
  if (!manualEntities || manualEntities.length === 0) return extractedEntities;

  // Build map of extracted entities by id for O(1) lookup
  const extractedMap = new Map();
  for (const e of extractedEntities) {
    extractedMap.set(e.entity_id, e);
  }

  const result = [...extractedEntities];

  for (const manual of manualEntities) {
    const id = manual.entity_id;
    if (extractedMap.has(id)) {
      // Merge: manual fields win, accumulate mention_count, union sources
      const extracted = extractedMap.get(id);
      const sourceSet = new Set([
        ...(Array.isArray(extracted.sources) ? extracted.sources : []),
        ...(Array.isArray(manual.sources) ? manual.sources : []),
      ]);
      const idx = result.findIndex(e => e.entity_id === id);
      result[idx] = {
        ...extracted,
        entity_name: manual.entity_name || extracted.entity_name,
        entity_type: manual.entity_type || extracted.entity_type,
        description: manual.description || extracted.description,
        mention_count: (extracted.mention_count || 0) + (manual.mention_count || 0),
        sources: [...sourceSet],
        extraction_method: 'manual',
      };
    } else {
      // Manual entity not in extracted results -- keep it as-is
      result.push({ ...manual });
    }
  }

  return result;
}

/**
 * Merge manually-created relationships back after a rebuild.
 * Manual relationships win on description; keywords are unioned.
 *
 * @param {Array} manualRels - Relationships with extraction_method === 'manual'
 * @param {Array} extractedRels - Freshly extracted relationships
 * @returns {Array} Merged relationships
 */
export function mergeManualRelationshipsWithExtracted(manualRels, extractedRels) {
  if (!manualRels || manualRels.length === 0) return extractedRels;

  const extractedKeys = new Map();
  for (const r of extractedRels) {
    extractedKeys.set(normalizeEdgeKey(r.source_entity, r.target_entity), r);
  }

  const result = [...extractedRels];

  for (const manual of manualRels) {
    const key = normalizeEdgeKey(manual.source_entity, manual.target_entity);
    if (extractedKeys.has(key)) {
      // Merge: union keywords, keep manual description if present
      const extracted = extractedKeys.get(key);
      const kwSet = new Set([
        ...(extracted.keywords || '').split(',').map(k => k.trim()).filter(Boolean),
        ...(manual.keywords || '').split(',').map(k => k.trim()).filter(Boolean),
      ]);
      const idx = result.findIndex(r => normalizeEdgeKey(r.source_entity, r.target_entity) === key);
      result[idx] = {
        ...extracted,
        keywords: [...kwSet].sort().join(', '),
        description: manual.description || extracted.description,
        extraction_method: 'manual',
        edge_type: manual.edge_type || extracted.edge_type,
      };
    } else {
      result.push({ ...manual });
    }
  }

  return result;
}

/**
 * Merge an array of relationships by normalized edge key (undirected).
 *
 * For relationships with the same (sorted) entity pair:
 *   - keywords: Set union, sorted alphabetically
 *   - description: Accumulate unique with <SEP>; flag for summarization at >= 8
 *   - weight: Sum
 *   - source_file: Union (stored as JSON array string)
 *   - extraction_method: "llm" if any is "llm"
 *
 * @param {Array} relationships
 * @returns {Array} Merged relationships
 */
export function mergeRelationships(relationships) {
  if (!relationships || relationships.length === 0) return [];

  const groups = new Map(); // edgeKey -> array of rels

  for (const r of relationships) {
    const key = normalizeEdgeKey(r.source_entity, r.target_entity);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  const result = [];

  for (const [key, group] of groups) {
    if (group.length === 1) {
      // Normalize source_file to JSON array
      const r = { ...group[0] };
      if (typeof r.source_file === 'string' && !r.source_file.startsWith('[')) {
        r.source_file = JSON.stringify([r.source_file]);
      }
      result.push(r);
      continue;
    }

    // Normalize entity pair ordering
    const [sortedSrc, sortedTgt] = [group[0].source_entity, group[0].target_entity].sort();

    // Union keywords
    const kwSet = new Set();
    for (const r of group) {
      const kws = (r.keywords || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
      for (const k of kws) kwSet.add(k);
    }
    const keywords = [...kwSet].sort().join(', ');

    // Accumulate unique descriptions
    const { description, needsSummarization } = accumulateDescriptions(group);

    // Sum weights
    let weight = 0;
    for (const r of group) weight += r.weight || 0;

    // Union source files
    const fileSet = new Set();
    for (const r of group) {
      const sf = r.source_file;
      if (typeof sf === 'string') {
        if (sf.startsWith('[')) {
          try { for (const f of JSON.parse(sf)) fileSet.add(f); } catch { fileSet.add(sf); }
        } else {
          fileSet.add(sf);
        }
      }
    }

    const hasLlm = group.some(r => r.extraction_method === 'llm');

    // Keep most specific (lowest weight) edge_type across the group
    const EDGE_WEIGHT_MAP = {
      manual: 0.5, related_to: 1.0, works_at: 1.5, member_of: 1.5,
      references: 2.0, located_in: 2.0, mentions: 2.5, subtopic_of: 3.0, co_occurs: 5.0,
    };
    let bestEdgeType = 'co_occurs';
    let bestEdgeWeight = 999;
    for (const r of group) {
      const et = r.edge_type || r.keywords?.split(',')[0]?.trim() || 'co_occurs';
      const ew = EDGE_WEIGHT_MAP[et] ?? 3.0;
      if (ew < bestEdgeWeight) { bestEdgeType = et; bestEdgeWeight = ew; }
    }

    const merged = {
      source_entity: sortedSrc,
      target_entity: sortedTgt,
      keywords,
      description,
      weight,
      source_file: JSON.stringify([...fileSet]),
      edge_type: bestEdgeType,
      extraction_method: hasLlm ? 'llm' : 'rule',
    };

    if (needsSummarization) {
      merged._needsSummarization = true;
    }

    result.push(merged);
  }

  return result;
}
