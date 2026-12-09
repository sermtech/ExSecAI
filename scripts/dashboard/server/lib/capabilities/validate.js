/**
 * validate.js -- the JSON-Schema SUBSET a capability action may declare for its params.
 *
 * WHY A SUBSET AND NOT A LIBRARY. ajv/typebox are not direct dependencies, and the
 * params a chat tool takes are flat: a question, an id, a count, a list of names.
 * The danger of a hand-written validator is a keyword it silently ignores -- a
 * module writes `pattern` or `minItems`, the check never runs, and the schema reads
 * as a guarantee. So `compileParamsSchema` THROWS on any keyword outside the subset,
 * at registration, and only a schema that compiled is ever used to validate.
 *
 * Supported:
 *   top level : { type: 'object', properties, required, additionalProperties: boolean }
 *   property  : type string  (enum, minLength, maxLength)
 *               type number | integer  (enum, minimum, maximum)
 *               type boolean
 *               type array with items = a string property schema
 *   anywhere  : description, title (annotations; they constrain nothing)
 *
 * `default` is REFUSED on purpose: nothing here applies it, so a module relying on it
 * would get undefined at run time.
 */

const ANNOTATIONS = ['description', 'title'];

const PROPERTY_KEYWORDS = {
  string: ['type', 'enum', 'minLength', 'maxLength', ...ANNOTATIONS],
  number: ['type', 'enum', 'minimum', 'maximum', ...ANNOTATIONS],
  integer: ['type', 'enum', 'minimum', 'maximum', ...ANNOTATIONS],
  boolean: ['type', ...ANNOTATIONS],
  array: ['type', 'items', ...ANNOTATIONS],
};

const TOP_KEYWORDS = ['type', 'properties', 'required', 'additionalProperties', ...ANNOTATIONS];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function refuseUnknownKeys(schema, allowed, where) {
  for (const key of Object.keys(schema)) {
    if (!allowed.includes(key)) {
      throw new Error(`${where}: unsupported schema keyword "${key}" (supported: ${allowed.join(', ')})`);
    }
  }
}

function checkNonNegativeInt(value, keyword, where) {
  if (value !== undefined && !(Number.isInteger(value) && value >= 0)) {
    throw new Error(`${where}: ${keyword} must be a non-negative integer`);
  }
}

function checkPropertySchema(schema, where) {
  if (!isPlainObject(schema)) throw new Error(`${where}: property schema must be an object`);
  const allowed = PROPERTY_KEYWORDS[schema.type];
  if (!allowed) {
    throw new Error(`${where}: unsupported type ${JSON.stringify(schema.type)} `
      + `(supported: ${Object.keys(PROPERTY_KEYWORDS).join(', ')})`);
  }
  refuseUnknownKeys(schema, allowed, where);

  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      throw new Error(`${where}: enum must be a non-empty array`);
    }
    for (const member of schema.enum) {
      if (describeTypeError(schema.type, member) !== null) {
        throw new Error(`${where}: enum member ${JSON.stringify(member)} is not of type ${schema.type}`);
      }
    }
  }
  checkNonNegativeInt(schema.minLength, 'minLength', where);
  checkNonNegativeInt(schema.maxLength, 'maxLength', where);
  for (const keyword of ['minimum', 'maximum']) {
    if (schema[keyword] !== undefined && !Number.isFinite(schema[keyword])) {
      throw new Error(`${where}: ${keyword} must be a finite number`);
    }
  }
  if (schema.type === 'array') {
    if (!isPlainObject(schema.items) || schema.items.type !== 'string') {
      throw new Error(`${where}: array items must be a string schema ({ type: 'string', ... })`);
    }
    checkPropertySchema(schema.items, `${where}.items`);
  }
}

/**
 * Check a params schema is inside the subset. THROWS naming the offending place.
 * @param {unknown} schema
 * @param {string} where - e.g. 'council.start.params'
 */
export function compileParamsSchema(schema, where) {
  if (!isPlainObject(schema)) throw new Error(`${where}: params schema must be an object`);
  if (schema.type !== 'object') throw new Error(`${where}: params schema must have type 'object'`);
  refuseUnknownKeys(schema, TOP_KEYWORDS, where);

  const properties = schema.properties ?? {};
  if (!isPlainObject(properties)) throw new Error(`${where}: properties must be an object`);
  for (const [name, prop] of Object.entries(properties)) {
    checkPropertySchema(prop, `${where}.properties.${name}`);
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) throw new Error(`${where}: required must be an array`);
    for (const name of schema.required) {
      if (!(name in properties)) {
        throw new Error(`${where}: required names "${name}", which is not in properties`);
      }
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    throw new Error(`${where}: additionalProperties must be a boolean`);
  }
}

/** null when `value` has JSON type `type`, else the reason. */
function describeTypeError(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string' ? null : 'expected string';
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : 'expected number';
    case 'integer': return Number.isInteger(value) ? null : 'expected integer';
    case 'boolean': return typeof value === 'boolean' ? null : 'expected boolean';
    case 'array': return Array.isArray(value) ? null : 'expected array';
    default: return `unsupported type ${type}`;
  }
}

function validateValue(schema, value, field) {
  const typeError = describeTypeError(schema.type, value);
  if (typeError) return `${field}: ${typeError}`;

  if (schema.enum && !schema.enum.includes(value)) {
    return `${field}: must be one of ${schema.enum.map((m) => JSON.stringify(m)).join(', ')}`;
  }
  if (schema.type === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      return `${field}: must be at least ${schema.minLength} characters`;
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return `${field}: must be at most ${schema.maxLength} characters`;
    }
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${field}: must be >= ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${field}: must be <= ${schema.maximum}`;
  }
  if (schema.type === 'array') {
    for (let i = 0; i < value.length; i++) {
      const err = validateValue(schema.items, value[i], `${field}[${i}]`);
      if (err) return err;
    }
  }
  return null;
}

/**
 * Validate params against a schema that has passed `compileParamsSchema`.
 * @returns {string|null} null when valid, else one error naming the field
 */
export function validateParams(schema, params) {
  if (!isPlainObject(params)) return 'params: expected object';
  const properties = schema.properties ?? {};
  for (const name of schema.required ?? []) {
    if (params[name] === undefined) return `${name}: is required`;
  }
  for (const [name, value] of Object.entries(params)) {
    const prop = properties[name];
    if (!prop) {
      if (schema.additionalProperties === false) return `${name}: is not an allowed parameter`;
      continue;
    }
    if (value === undefined) continue;
    const err = validateValue(prop, value, name);
    if (err) return err;
  }
  return null;
}
