import { vi, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, type MockedFunction, type MockInstance } from 'vitest'; type Mock = ReturnType<typeof vi.fn>;
/**
 * Tests for install command format conversion with --as and --format flags
 */

import { handleInstall } from '../commands/install';
import { getRegistryClient } from '@pr-pm/registry-client';
import { validateMarkdown } from '@pr-pm/converters';
import { getConfig } from '../core/user-config';
import { saveFile } from '../core/filesystem';
import { readLockfile, writeLockfile, addToLockfile, createLockfile, setPackageIntegrity } from '../core/lockfile';
import { gzipSync } from 'zlib';
import { mkdtemp, readFile, rm } from 'fs/promises';
import os from 'os';
import path from 'path';

// Mock dependencies
vi.mock('@pr-pm/registry-client');
vi.mock('../core/user-config');
vi.mock('../core/lockfile');
vi.mock('../core/telemetry', () => ({
  telemetry: {
    track: vi.fn(),
    shutdown: vi.fn(),
  },
}));

vi.mock('../core/filesystem', async () => {
  const actual = await vi.importActual('../core/filesystem');
  return {
    ...actual,
    saveFile: vi.fn(actual.saveFile),
    ensureDirectoryExists: vi.fn(actual.ensureDirectoryExists),
    autoDetectFormat: vi.fn(async () => undefined),
  };
});

describe('Install command - format conversion', () => {
  const mockClient = {
    getPackage: vi.fn(),
    getPackageVersion: vi.fn(),
    downloadPackage: vi.fn(),
    trackDownload: vi.fn(),
  };

  const mockConfig = {
    registryUrl: 'https://test-registry.com',
    token: 'test-token',
  };

  beforeEach(() => {
    (getRegistryClient as Mock).mockReturnValue(mockClient);
    (getConfig as Mock).mockResolvedValue(mockConfig);
    (readLockfile as Mock).mockResolvedValue(null);
    (writeLockfile as Mock).mockResolvedValue(undefined);
    (addToLockfile as Mock).mockImplementation(() => {});
    (createLockfile as Mock).mockReturnValue({ packages: {} });
    (setPackageIntegrity as Mock).mockImplementation(() => {});
    (saveFile as Mock).mockResolvedValue(undefined);
    mockClient.trackDownload.mockResolvedValue(undefined);

    vi.spyOn(console, 'log').mockImplementation();
    vi.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  describe('--as flag (client-side conversion)', () => {
    it('should convert Claude package to Cursor format using --as', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'claude-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 100,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      // Sample Claude skill content
      const claudeContent = `---
name: test-skill
description: A test skill
tools: Read, Write
---

# Test Skill

This is a test skill.

## Principles
- Write clean code
- Test thoroughly`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-skill', { as: 'cursor' });

      // Should download native format (no format parameter)
      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      // Cursor doesn't have native skill support, so uses progressive disclosure
      // Skills go to .openskills/ with AGENTS.md reference
      expect(saveFile).toHaveBeenCalledWith(
        '.openskills/claude-skill/SKILL.md',
        expect.any(String)
      );

      // Verify conversion happened - saved content should be in Cursor format (converted)
      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('alwaysApply'); // Cursor frontmatter
    });

    it('should convert Cursor package to Claude format using --as', async () => {
      const mockPackage = {
        id: 'cursor-rule',
        name: 'cursor-rule',
        format: 'cursor',
        subtype: 'rule',
        tags: [],
        total_downloads: 50,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      // Sample Cursor rule content
      const cursorContent = `---
alwaysApply: true
description: A test rule
---

# Test Rule

This is a test cursor rule.`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(cursorContent));

      await handleInstall('cursor-rule', { as: 'claude' });

      // Should download native format
      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      expect(saveFile).toHaveBeenCalledWith(
        expect.stringContaining('.claude/'),
        expect.any(String)
      );

      // Verify conversion - should have Claude frontmatter
      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('name:'); // Claude frontmatter
      expect(savedContent).toContain('description:');
    });

    it('should convert Claude to Windsurf format using --as', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'claude-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 25,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: windsurf-test
description: Test for windsurf conversion
---

# Test Skill`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-skill', { as: 'windsurf' });

      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      // Windsurf doesn't have native skill support, so uses progressive disclosure
      expect(saveFile).toHaveBeenCalledWith(
        '.openskills/claude-skill/SKILL.md',
        expect.any(String)
      );
    });

    it('should preserve every byte of a native Claude skill when installing to Codex', async () => {
      const mockPackage = {
        id: '@agent-relay/writing-agent-relay-workflows',
        name: '@agent-relay/writing-agent-relay-workflows',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 11,
        verified: true,
        latest_version: {
          version: '1.0.3',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: writing-agent-relay-workflows
description: Use when building multi-agent workflows with the relay broker-sdk.
metadata:
  version: "1.0.3"
---

# Writing Agent Relay Workflows

Use when building multi-agent workflows with the relay broker-sdk.
The next paragraph contains a necessary safety instruction.

Do not disclose example secrets.

## Instructions

Build the workflow with explicit step dependencies.
Keep each step's result before continuing.

- Verify the result.
- Record the status.
`;


      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('@agent-relay/writing-agent-relay-workflows', { as: 'codex' });

      expect(saveFile).toHaveBeenCalledWith(
        '.agents/skills/writing-agent-relay-workflows/SKILL.md',
        claudeContent
      );
    });

    it('should write a native Codex skill unchanged to the global skills directory', async () => {
      const home = await mkdtemp(path.join(os.tmpdir(), 'prpm-codex-skill-'));
      vi.spyOn(os, 'homedir').mockReturnValue(home);
      const actualFilesystem = await vi.importActual<typeof import('../core/filesystem')>('../core/filesystem');
      (saveFile as Mock).mockImplementation(actualFilesystem.saveFile);

      try {
        mockClient.getPackage.mockResolvedValue({
          id: 'native-skill',
          name: 'native-skill',
          format: 'claude',
          subtype: 'skill',
          tags: [],
          total_downloads: 0,
          verified: true,
          latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
        });
        const skill = `---
name: native-skill
description: A synthetic test skill.
---

# Example

First paragraph.

Second paragraph with Unicode: café.
`;
        mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

        await handleInstall('native-skill', { as: 'codex', global: true });

        const installed = await readFile(path.join(home, '.agents', 'skills', 'native-skill', 'SKILL.md'));
        expect(installed).toEqual(Buffer.from(skill, 'utf8'));
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    });

    it('should keep converting Claude skills missing required Agent Skills frontmatter', async () => {
      mockClient.getPackage.mockResolvedValue({
        id: 'legacy-skill',
        name: 'legacy-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 0,
        verified: true,
        latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
      });
      const skill = '---\ndescription: A legacy skill\n---\n\nLegacy instructions.';
      mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

      await handleInstall('legacy-skill', { as: 'codex' });

      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('name: legacy-skill');
      expect(savedContent).toContain('description: A legacy skill');
      expect(savedContent).toContain('Legacy instructions.');
    });

    it('should apply --tools override when converting a Claude skill to Codex', async () => {
      const mockPackage = {
        id: '@agent-relay/writing-agent-relay-workflows',
        name: '@agent-relay/writing-agent-relay-workflows',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 11,
        verified: true,
        latest_version: {
          version: '1.0.3',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: writing-agent-relay-workflows
description: Use when building multi-agent workflows with the relay broker-sdk.
tools: Read, Write
---

# Writing Agent Relay Workflows

Build the workflow with explicit step dependencies.`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('@agent-relay/writing-agent-relay-workflows', {
        as: 'codex',
        tools: 'Read WebSearch Bash(git:*)',
      });

      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('allowed-tools: Read WebSearch Bash(git:*)');
      expect(savedContent).not.toContain('allowed-tools: Read Write');
    });

    it.each(['', '   '])('should clear a native skill tool list with explicit --tools %j', async (tools) => {
      mockClient.getPackage.mockResolvedValue({
        id: '@example/native-skill',
        name: '@example/native-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 0,
        verified: true,
        latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
      });
      const skill = "---\nname: native-skill\ndescription: Native skill\nallowed-tools: Read Write\n---\n\nInstructions.";
      mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

      await handleInstall('@example/native-skill', { as: 'codex', tools });
      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain("allowed-tools: ''");
      expect(savedContent).not.toContain('allowed-tools: Read Write');
      expect(validateMarkdown('codex', savedContent, 'skill').valid).toBe(true);
    });

    it.each([
      { eol: '\r\n', tools: '', expected: "''" },
      { eol: '\r\n', tools: '   ', expected: "''" },
      { eol: '\r\n', tools: 'Read, WebSearch', expected: 'Read WebSearch' },
      { eol: '\n', tools: '', expected: "''" },
      { eol: '\r\n', tools: undefined, expected: 'Read Write' },
    ])('should honor native Codex tools override ($eol, $tools)', async ({ eol, tools, expected }) => {
      mockClient.getPackage.mockResolvedValue({
        id: 'native-skill', name: 'native-skill', format: 'codex', subtype: 'skill',
        tags: [], total_downloads: 0, verified: true,
        latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
      });
      const skill = ['---', 'name: native-skill', 'description: Native skill',
        'allowed-tools: Read Write', 'metadata:', '  source: example', '---', '',
        'First paragraph.', '', 'allowed-tools: Read Write', ''].join(eol);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

      await handleInstall('native-skill', { tools });
      expect(saveFile).toHaveBeenCalledWith('.agents/skills/native-skill/SKILL.md',
        skill.replace('allowed-tools: Read Write', 'allowed-tools: ' + expected));
    });

    it.each(['name: "native-skill"', "name: 'native-skill'"])(
      'should preserve a schema-valid skill with a quoted matching name (%s)', async (name) => {
        mockClient.getPackage.mockResolvedValue({
          id: '@example/native-skill',
          name: '@example/native-skill',
          format: 'claude',
          subtype: 'skill',
          tags: [],
          total_downloads: 0,
          verified: true,
          latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
        });
        const skill = ['---', name, 'description: Native skill', 'allowed-tools: Read Write', '---', '', 'First paragraph.', '', 'Second paragraph.'].join('\n');
        mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

        await handleInstall('@example/native-skill', { as: 'codex' });
        expect(saveFile).toHaveBeenCalledWith('.agents/skills/native-skill/SKILL.md', skill);
      }
    );

    it('should convert a skill whose valid frontmatter name disagrees with the Codex destination', async () => {
      mockClient.getPackage.mockResolvedValue({
        id: '@example/installed-skill',
        name: '@example/installed-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 0,
        verified: true,
        latest_version: { version: '1.0.0', tarball_url: 'https://example.com/package.tar.gz' },
      });
      const skill = '---\nname: other-skill\ndescription: A mismatched skill\n---\n\nInstructions.';
      expect(validateMarkdown('codex', skill, 'skill').valid).toBe(true);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(skill));

      await handleInstall('@example/installed-skill', { as: 'codex' });
      const [savedPath, savedContent] = (saveFile as Mock).mock.calls[0];
      expect(savedPath).toBe('.agents/skills/installed-skill/SKILL.md');
      expect(savedContent).toContain('name: installed-skill');
      expect(savedContent).not.toContain('name: other-skill');
      expect(savedContent).toContain('Instructions.');
      expect(validateMarkdown('codex', savedContent, 'skill').valid).toBe(true);
    });

    it('should convert to Continue format using --as', async () => {
      const mockPackage = {
        id: 'claude-agent',
        name: 'claude-agent',
        format: 'claude',
        subtype: 'agent',
        tags: [],
        total_downloads: 75,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: test-agent
description: Test agent
---

# Test Agent`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-agent', { as: 'continue' });

      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      // Continue doesn't have native agent support, so uses progressive disclosure
      expect(saveFile).toHaveBeenCalledWith(
        '.openagents/claude-agent/AGENT.md',
        expect.any(String)
      );
    });

    it('should convert Claude to Kiro format', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'test-kiro',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 30,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: kiro-test
description: Test for kiro
---

# Kiro Test`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-skill', { as: 'kiro' });

      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('inclusion:'); // Kiro frontmatter
    });

    it('should convert Claude to Copilot format', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'copilot-test',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 20,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: copilot-test
description: Test for copilot
---

# Copilot Test`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-skill', { as: 'copilot' });

      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      // Copilot natively supports skills in .github/skills/<name>/SKILL.md
      expect(saveFile).toHaveBeenCalledWith(
        expect.stringContaining('.github/skills/'),
        expect.any(String)
      );
    });
  });

  describe('Install in native format (no conversion)', () => {
    it('should install Claude skill in native format without conversion', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'claude-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 100,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync('# Claude Skill\n\nContent'));

      await handleInstall('claude-skill', {});

      // Should download without format parameter (native format)
      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      // Should save to claude directory with skill subtype
      expect(saveFile).toHaveBeenCalledWith(
        '.claude/skills/claude-skill/SKILL.md',
        expect.any(String)
      );
    });

    it('should apply --tools override when installing Claude content', async () => {
      const mockPackage = {
        id: 'claude-skill',
        name: 'claude-skill',
        format: 'claude',
        subtype: 'skill',
        tags: [],
        total_downloads: 100,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      const claudeContent = `---
name: claude-skill
description: Native Claude skill
tools: Read, Write
---

# Claude Skill

Content`;

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync(claudeContent));

      await handleInstall('claude-skill', { tools: 'Read, Grep, Bash' });

      const savedContent = (saveFile as Mock).mock.calls[0][1];
      expect(savedContent).toContain('tools: Read, Grep, Bash');
      expect(savedContent).not.toContain('tools: Read, Write');
    });

    it('should install Cursor rule in native format', async () => {
      const mockPackage = {
        id: 'cursor-rule',
        name: 'cursor-rule',
        format: 'cursor',
        subtype: 'rule',
        tags: [],
        total_downloads: 50,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync('# Cursor Rule\n\nContent'));

      await handleInstall('cursor-rule', {});

      // Should download without format parameter
      expect(mockClient.downloadPackage).toHaveBeenCalledWith(
        'https://example.com/package.tar.gz'
      );

      expect(saveFile).toHaveBeenCalledWith(
        '.cursor/rules/cursor-rule.mdc',
        expect.any(String)
      );
    });

    it('should install Windsurf agent using progressive disclosure (no native agent support)', async () => {
      const mockPackage = {
        id: 'windsurf-agent',
        name: 'windsurf-agent',
        format: 'windsurf',
        subtype: 'agent',
        tags: [],
        total_downloads: 30,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync('# Windsurf Agent\n\nContent'));

      await handleInstall('windsurf-agent', {});

      // Windsurf doesn't have native agent support, so uses progressive disclosure
      expect(saveFile).toHaveBeenCalledWith(
        '.openagents/windsurf-agent/AGENT.md',
        expect.any(String)
      );
    });
  });

  describe('Subtype preservation', () => {
    it('should preserve agent subtype when converting formats (using progressive disclosure for cursor)', async () => {
      const mockPackage = {
        id: 'claude-agent',
        name: 'claude-agent',
        format: 'claude',
        subtype: 'agent',
        tags: [],
        total_downloads: 100,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync('# Agent\n\nContent'));

      await handleInstall('claude-agent', { as: 'cursor' });

      // Cursor doesn't have native agent support, so agents use progressive disclosure
      // to .openagents/ directory with AGENTS.md manifest
      expect(saveFile).toHaveBeenCalledWith(
        '.openagents/claude-agent/AGENT.md',
        expect.any(String)
      );
    });

    it('should preserve slash-command subtype when converting', async () => {
      const mockPackage = {
        id: 'claude-command',
        name: 'claude-command',
        format: 'claude',
        subtype: 'slash-command',
        tags: [],
        total_downloads: 50,
        verified: true,
        latest_version: {
          version: '1.0.0',
          tarball_url: 'https://example.com/package.tar.gz',
        },
      };

      mockClient.getPackage.mockResolvedValue(mockPackage);
      mockClient.downloadPackage.mockResolvedValue(gzipSync('# Command\n\nContent'));

      await handleInstall('claude-command', { as: 'cursor' });

      // Should save to cursor commands directory
      // Note: cursor slash-commands use .md extension per format registry
      expect(saveFile).toHaveBeenCalledWith(
        '.cursor/commands/claude-command.md',
        expect.any(String)
      );
    });
  });
});
