// Shared utilities for inserting agents and skills into task content

export const findLineIndex = (lines: string[], prefix: string): number =>
  lines.findIndex(l => l.startsWith(prefix));

export const getInsertionIndex = (
  lines: string[],
  preferredAfter: string,
  fallbackAfter: string
): number => {
  const preferredIdx = findLineIndex(lines, preferredAfter);
  if (preferredIdx >= 0) return preferredIdx + 1;

  const fallbackIdx = findLineIndex(lines, fallbackAfter);
  return fallbackIdx >= 0 ? fallbackIdx + 1 : 1;
};

export const updateAgentLine = (lines: string[], name: string): void => {
  const agentIdx = findLineIndex(lines, 'Agent:');

  if (agentIdx >= 0) {
    lines[agentIdx] = `Agent: ${name}`;
  } else {
    const insertIdx = getInsertionIndex(lines, 'Status:', '');
    lines.splice(insertIdx, 0, `Agent: ${name}`);
  }
};

export const updateSkillsLine = (lines: string[], name: string): void => {
  const skillIdx = findLineIndex(lines, 'Skills:');

  if (skillIdx >= 0) {
    const existing = lines[skillIdx].replace('Skills:', '').trim();
    const skills = existing ? existing.split(',').map(s => s.trim()) : [];

    if (!skills.includes(name)) {
      skills.push(name);
      lines[skillIdx] = `Skills: ${skills.join(', ')}`;
    }
  } else {
    const insertIdx = getInsertionIndex(lines, 'Agent:', 'Status:');
    lines.splice(insertIdx, 0, `Skills: ${name}`);
  }
};

// Main API - inserts agent or skill reference into task content
export const insertReferenceIntoContent = (
  content: string,
  type: 'agent' | 'skill',
  name: string
): string => {
  const lines = content.split('\n');

  if (type === 'agent') {
    updateAgentLine(lines, name);
  } else {
    updateSkillsLine(lines, name);
  }

  return lines.join('\n');
};
