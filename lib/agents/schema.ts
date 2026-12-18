/**
 * A small JSON-schema subset for tool inputs: object/string/number/integer/boolean, properties, required,
 * additionalProperties:false, enum, minLength/maxLength, minimum/maximum and format:"email".
 * Model-proposed tool arguments are always checked against the tool's published schema.
 */
export type Schema = {
  type: "object" | "string" | "number" | "integer" | "boolean";
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: (string | number)[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  format?: "email";
  description?: string;
};

const TYPES = ["object", "string", "number", "integer", "boolean"];
const KEYS = new Set(["type", "properties", "required", "additionalProperties", "enum", "minLength", "maxLength", "minimum", "maximum", "format", "description"]);

/** Checks that a schema only uses the supported keywords; returns a list of problems. */
export function checkSchemaDef(s: unknown, path = "$"): string[] {
  if (!s || typeof s !== "object" || Array.isArray(s)) return [`${path} must be an object`];
  const o = s as Record<string, unknown>;
  const errs: string[] = [];
  for (const k of Object.keys(o)) if (!KEYS.has(k)) errs.push(`${path}.${k} is not a supported keyword`);
  if (!TYPES.includes(o.type as string)) errs.push(`${path}.type must be one of ${TYPES.join(", ")}`);
  if (o.type === "object") {
    if (path === "$" && o.additionalProperties !== false) errs.push("$.additionalProperties must be false");
    const props = (o.properties ?? {}) as Record<string, unknown>;
    if (typeof props !== "object") errs.push(`${path}.properties must be an object`);
    else for (const [k, v] of Object.entries(props)) errs.push(...checkSchemaDef(v, `${path}.${k}`));
    if (o.required && (!Array.isArray(o.required) || o.required.some((r) => typeof r !== "string" || !(r in props)))) errs.push(`${path}.required must list defined properties`);
  }
  if (o.type === "string" && o.maxLength === undefined && !o.enum) errs.push(`${path}.maxLength is required for strings`);
  return errs;
}

export function validateArgs(schema: Schema, value: unknown, path = "args"): string[] {
  const errs: string[] = [];
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path} must be an object`];
      const v = value as Record<string, unknown>;
      for (const r of schema.required ?? []) if (v[r] === undefined) errs.push(`${path}.${r} is required`);
      for (const [k, x] of Object.entries(v)) {
        const sub = schema.properties?.[k];
        if (!sub) {
          if (schema.additionalProperties === false) errs.push(`${path}.${k} is not allowed`);
        } else errs.push(...validateArgs(sub, x, `${path}.${k}`));
      }
      return errs;
    }
    case "string":
      if (typeof value !== "string") return [`${path} must be a string`];
      if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${path} is too short`);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${path} is longer than ${schema.maxLength}`);
      if (schema.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) errs.push(`${path} must be an email`);
      break;
    case "number":
    case "integer":
      if (typeof value !== "number" || !Number.isFinite(value) || (schema.type === "integer" && !Number.isInteger(value))) return [`${path} must be ${schema.type === "integer" ? "an integer" : "a number"}`];
      if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path} is below ${schema.minimum}`);
      if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path} is above ${schema.maximum}`);
      break;
    case "boolean":
      if (typeof value !== "boolean") return [`${path} must be true or false`];
  }
  if (schema.enum && !schema.enum.includes(value as string | number)) errs.push(`${path} must be one of ${schema.enum.join(", ")}`);
  return errs;
}
