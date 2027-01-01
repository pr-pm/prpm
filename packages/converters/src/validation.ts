import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import type { Format, Subtype } from './types/canonical.js';

// Get the directory where this file is located (ESM)
const currentDirname = dirname(fileURLToPath(import.meta.url));

// Initialize Ajv with strict mode disabled for better compatibility
const ajv = new Ajv({
  allErrors: true,
  verbose: true,
  strict: false,
});

// Add format validators (email, uri, etc.)
addFormats(ajv);

// FormatType extends Format with 'canonical' for internal validation
export type FormatType = Format | 'canonical';

// SubtypeType is the same as Subtype from canonical
export type SubtypeType = Subtype;

export interface ValidationError {
  path: string;
  message: string;
  value?: unknown;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}

// Cache compiled schemas (format or format+subtype)
const schemaCache = new Map<string, ReturnType<typeof ajv.compile>>();

/**
 * Load and compile a JSON schema for a specific format and optional subtype
 */
function loadSchema(format: FormatType, subtype?: SubtypeType): ReturnType<typeof ajv.compile> {
  const cacheKey = subtype ? `${format}:${subtype}` : format;

  // Check cache first
  if (schemaCache.has(cacheKey)) {
    return schemaCache.get(cacheKey)!;
  }

  // Determine schema filename based on format and subtype
  let schemaFilename: string | undefined;

  // Subtype-specific schemas take precedence
  if (subtype) {
    const subtypeSchemaMap: Record<string, string> = {
      'claude:agent': 'claude-agent.schema.json',
      'claude:skill': 'claude-skill.schema.json',
      'claude:slash-command': 'claude-slash-command.schema.json',
      'claude:hook': 'claude-hook.schema.json',
      'claude:plugin': 'claude-plugin.schema.json',
      'copilot:skill': 'agent-skills.schema.json',
      'cursor:slash-command': 'cursor-command.schema.json',
      'cursor:hook': 'cursor-hooks.schema.json', // cursor + hook subtype uses cursor-hooks schema
      'cursor:plugin': 'cursor-plugin.schema.json',
      'kiro:hook': 'kiro-hook.schema.json',
      'kiro:agent': 'kiro-agent.schema.json',
      'droid:skill': 'droid-skill.schema.json',
      'droid:slash-command': 'droid-slash-command.schema.json',
      'droid:hook': 'droid-hook.schema.json',
      'opencode:slash-command': 'opencode-slash-command.schema.json',
      'opencode:plugin': 'opencode-plugin.schema.json',
      'opencode:skill': 'agent-skills.schema.json',
      'codex:skill': 'agent-skills.schema.json',
      'codex:agent': 'codex-agent-role.schema.json',
      'gemini:extension': 'gemini-extension.schema.json',
      'amp:skill': 'agent-skills.schema.json',
      'amp:slash-command': 'amp-command.schema.json',
      'mcp:server': 'mcp-server.schema.json',
    };

    schemaFilename = subtypeSchemaMap[cacheKey];
  }

  // Fall back to format-level schema if no subtype schema exists
  if (!schemaFilename) {
    const schemaMap: Partial<Record<FormatType, string>> = {
      'cursor': 'cursor.schema.json',
      'claude': 'claude.schema.json',
      'continue': 'continue.schema.json',
      'windsurf': 'windsurf.schema.json',
      'copilot': 'copilot.schema.json',
      'kiro': 'kiro-steering.schema.json',
      'agents.md': 'agents-md.schema.json',
      'gemini': 'gemini.schema.json',
      'opencode': 'opencode.schema.json',
      'ruler': 'ruler.schema.json',
      'droid': 'droid.schema.json',
      'trae': 'trae.schema.json',
      'aider': 'aider.schema.json',
      'zencoder': 'zencoder.schema.json',
      'replit': 'replit.schema.json',
      'amp': 'amp.schema.json',
      'canonical': 'canonical.schema.json',
      // generic and mcp don't have specific schemas, will use fallback
    };
    schemaFilename = schemaMap[format] || `${format}.schema.json`;
  }

  // Load schema from file
  const schemaDirectories = [
    join(currentDirname, '..', 'schemas'),
    join(currentDirname, 'schemas'),
  ];

  let schemaContent: string | null = null;
  let schemaPath: string | null = null;

  for (const dir of schemaDirectories) {
    const candidate = join(dir, schemaFilename);
    try {
      schemaContent = readFileSync(candidate, 'utf-8');
      schemaPath = candidate;
      break;
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
      continue;
    }
  }

  if (!schemaContent || !schemaPath) {
    throw new Error(`Schema file "${schemaFilename}" not found. Looked in: ${schemaDirectories.join(', ')}`);
  }
  const schema = JSON.parse(schemaContent);

  // Compile and cache
  const compiled = ajv.compile(schema);
  schemaCache.set(cacheKey, compiled);

  return compiled;
}

/**
 * Validate data against a format's JSON schema (with optional subtype for more specific validation)
 */
export function validateFormat(
  format: FormatType,
  data: unknown,
  subtype?: SubtypeType
): ValidationResult {
  try {
    const validate = loadSchema(format, subtype);
    const valid = validate(data);

    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];

    if (!valid && validate.errors) {
      for (const error of validate.errors) {
        const params = error.params as {
          missingProperty?: string;
          additionalProperty?: string;
          allowedValues?: unknown[];
        };
        const path = error.instancePath || '/' + (params.missingProperty || '');
        let message = error.message || 'Validation error';

        // Enhance error messages with additional context
        if (error.keyword === 'additionalProperties' && params.additionalProperty) {
          message = `${message}: '${params.additionalProperty}'`;
        } else if (error.keyword === 'enum' && params.allowedValues) {
          message = `${message}. Allowed values: ${params.allowedValues.join(', ')}`;
        }

        // Categorize as error or warning based on severity
        const validationError: ValidationError = {
          path,
          message: `${path}: ${message}`,
          value: error.data,
        };

        // Some errors are warnings (e.g., deprecated fields)
        if (error.keyword === 'deprecated') {
          warnings.push(validationError);
        } else {
          errors.push(validationError);
        }
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  } catch (error) {
    return {
      valid: false,
      errors: [
        {
          path: '/',
          message: `Schema validation failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        },
      ],
      warnings: [],
    };
  }
}

/**
 * Validate converted package structure before outputting
 * This validates the internal structure (frontmatter + content)
 */
export function validateConversion(
  format: FormatType,
  frontmatter: Record<string, unknown>,
  content: string,
  subtype?: SubtypeType
): ValidationResult {
  // Construct validation data based on format
  const data = {
    frontmatter,
    content,
  };

  return validateFormat(format, data, subtype);
}

/**
 * Parse markdown with YAML frontmatter
 */
export function parseMarkdownWithFrontmatter(markdown: string): {
  frontmatter: Record<string, unknown>;
  content: string;
} {
  const lines = markdown.split('\n');

  // Check if starts with frontmatter delimiter
  if (lines[0] !== '---') {
    return {
      frontmatter: {},
      content: markdown,
    };
  }

  // Find closing delimiter
  const closingIndex = lines.slice(1).indexOf('---');
  if (closingIndex === -1) {
    return {
      frontmatter: {},
      content: markdown,
    };
  }

  // Extract and parse frontmatter
  let frontmatterText = lines.slice(1, closingIndex + 1).join('\n');

  // Preprocess: Claude's argument-hint format `[arg1] [arg2] [arg3]` is invalid YAML
  // (YAML interprets [arg1] as an array start). Quote these values to make them valid.
  // Matches: argument-hint: [foo] [bar] ... (multiple bracketed items without commas)
  frontmatterText = frontmatterText.replace(
    /^(argument-hint:\s*)(\[[\w-]+\](?:\s+\[[\w-]+\])+)\s*$/m,
    (_, prefix, value) => `${prefix}"${value}"`
  );

  let frontmatter: Record<string, unknown> = {};

  try {
    const parsed = yaml.load(frontmatterText);
    if (typeof parsed === 'object' && parsed !== null) {
      frontmatter = parsed as Record<string, unknown>;
    }
  } catch {
    // Invalid YAML, return empty frontmatter
  }

  // Extract content (everything after closing delimiter)
  const content = lines.slice(closingIndex + 2).join('\n');

  return { frontmatter, content };
}

/**
 * Validate markdown content (with frontmatter) against a format's schema
 * This is a convenience function for converters
 */
export function validateMarkdown(
  format: FormatType,
  markdown: string,
  subtype?: SubtypeType
): ValidationResult {
  const { frontmatter, content } = parseMarkdownWithFrontmatter(markdown);

  // Some formats/subtypes don't use frontmatter - validate as content-only
  // - Windsurf, agents.md, and ruler: never have frontmatter
  // - Cursor slash-commands: plain markdown files, no frontmatter
  const noFrontmatterFormats = ['windsurf', 'agents.md', 'ruler'];
  const noFrontmatterSubtypes: Record<string, string[]> = {
    cursor: ['slash-command'],
  };

  const isNoFrontmatter =
    noFrontmatterFormats.includes(format) ||
    (subtype && noFrontmatterSubtypes[format]?.includes(subtype));

  if (isNoFrontmatter) {
    return validateFormat(format, { content: markdown }, subtype);
  }

  return validateConversion(format, frontmatter, content, subtype);
}

/**
 * Format validation errors for display to users
 */
export function formatValidationErrors(result: ValidationResult): string {
  const lines: string[] = [];

  if (result.errors.length > 0) {
    lines.push('Validation Errors:');
    for (const error of result.errors) {
      lines.push(`  - ${error.message}`);
    }
  }

  if (result.warnings.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('Warnings:');
    for (const warning of result.warnings) {
      lines.push(`  - ${warning.message}`);
    }
  }

  return lines.join('\n');
}
