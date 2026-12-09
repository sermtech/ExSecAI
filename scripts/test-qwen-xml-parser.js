/**
 * Unit test for the Qwen XML tool call parser logic.
 */

const QWEN_FUNCTION_RE = /<function=([\w.-]+)>([\s\S]*?)<\/function>/g;
const QWEN_PARAM_RE = /<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/g;

function parseQwenXmlToolCalls(text) {
  const results = [];
  QWEN_FUNCTION_RE.lastIndex = 0;
  let match;
  while ((match = QWEN_FUNCTION_RE.exec(text)) !== null) {
    const funcName = match[1];
    const body = match[2];
    const args = {};
    QWEN_PARAM_RE.lastIndex = 0;
    let paramMatch;
    while ((paramMatch = QWEN_PARAM_RE.exec(body)) !== null) {
      const key = paramMatch[1].trim();
      let value = paramMatch[2].trim();
      if (key) {
        try { value = JSON.parse(value); } catch {}
        args[key] = value;
      }
    }
    results.push({ name: funcName, arguments: args });
  }
  return results;
}

function stripQwenXmlFromText(text) {
  let cleaned = text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "");
  cleaned = cleaned.replace(/<function=[\w.-]+>[\s\S]*?<\/function>/g, "");
  cleaned = cleaned.replace(/<\/tool_call>/g, "");
  return cleaned.trim();
}

// Test cases from actual model output
const tests = [
  {
    name: "flash model - text before tool call",
    input: `I'll read the first line of the CLAUDE.md file for you.\n\n<function=read_file>\n<parameter=path>\nCLAUDE.md\n</parameter>\n</function>\n</tool_call>`,
  },
  {
    name: "flash model - multiline params",
    input: `I'll read the file for you.

<function=read_file>
<parameter=path>
CLAUDE.md
</parameter>
</function>
</tool_call>`,
  },
  {
    name: "pure tool call (no text prefix)",
    input: `<tool_call>
<function=get_weather>
<parameter=location>Boston</parameter>
</function>
</tool_call>`,
  },
  {
    name: "multiple tool calls",
    input: `Let me read both files.

<function=read>
<parameter=path>CLAUDE.md</parameter>
</function>

<function=read>
<parameter=path>README.md</parameter>
</function>
</tool_call>`,
  },
  {
    name: "tool call with multiple params",
    input: `<function=bash>
<parameter=command>ls -la</parameter>
<parameter=timeout>5000</parameter>
</function>`,
  },
  {
    name: "no tool call (plain text)",
    input: "The weather in Boston is sunny today.",
  },
];

let pass = 0;
let fail = 0;

for (const t of tests) {
  const parsed = parseQwenXmlToolCalls(t.input);
  const cleaned = stripQwenXmlFromText(t.input);
  console.log(`\nTest: ${t.name}`);
  console.log(`  Parsed: ${JSON.stringify(parsed)}`);
  console.log(`  Cleaned text: "${cleaned}"`);

  if (t.name.includes("no tool call")) {
    if (parsed.length === 0) { console.log("  PASS"); pass++; }
    else { console.log("  FAIL: expected 0 tool calls"); fail++; }
  } else if (t.name.includes("multiple tool calls")) {
    if (parsed.length === 2) { console.log("  PASS"); pass++; }
    else { console.log(`  FAIL: expected 2 tool calls, got ${parsed.length}`); fail++; }
  } else if (t.name.includes("multiple params")) {
    if (parsed.length === 1 && parsed[0].arguments.command === "ls -la" && parsed[0].arguments.timeout === 5000) {
      console.log("  PASS"); pass++;
    } else { console.log("  FAIL: params mismatch"); fail++; }
  } else {
    if (parsed.length >= 1 && parsed[0].name && Object.keys(parsed[0].arguments).length > 0) {
      console.log("  PASS"); pass++;
    } else { console.log("  FAIL: expected at least 1 tool call with args"); fail++; }
  }
}

console.log(`\n--- ${pass}/${pass+fail} tests passed ---`);
if (fail > 0) process.exit(1);
