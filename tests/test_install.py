"""Installer scenarios. All destinations and memory stores are disposable."""
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = ROOT / 'scripts/install_global.py'
sys.path.insert(0, str(ROOT / 'scripts'))
from host_files import host_files, render  # noqa: E402


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='oesc install ')
        self.root = Path(self.temp.name)
        self.target = self.root / 'host files'
        self.memory = self.root / 'memory'
        self.skills = self.root / 'skills'

    def tearDown(self):
        self.temp.cleanup()

    def run_install(self, host='codex', *extra, success=True):
        args = [sys.executable, str(INSTALLER), '--host', host, '--target', str(self.target),
                '--memory-home', str(self.memory), '--skills-dir', str(self.skills), *extra]
        env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}
        result = subprocess.run(args, text=True, capture_output=True, env=env, timeout=30)
        if success:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_dry_run_both_hosts_writes_nothing(self):
        for host in ('opencode', 'codex'):
            self.run_install(host, '--dry-run', '--install-runtime')
            self.assertEqual(list(self.root.iterdir()), [])

    def test_opencode_suite_and_policy_merge_preserve_existing_memory(self):
        self.memory.mkdir()
        policy = {'agents': [{'name': 'existing', 'private': True, 'hasGlobalAccess': False}], 'custom': 42}
        (self.memory / 'config.json').write_text(json.dumps(policy))
        (self.memory / 'memories.json').write_bytes(b'existing memory bytes')
        self.run_install('opencode')
        self.assertTrue((self.target / 'plugins/context-inject/index.ts').is_file())
        self.assertTrue((self.target / 'agents/ORACLE.md').is_file())
        actual = json.loads((self.memory / 'config.json').read_text())
        self.assertEqual(actual['agents'][0], policy['agents'][0])
        self.assertEqual(actual['custom'], 42)
        self.assertTrue(next(row for row in actual['agents'] if row['name'] == 'ORACLE')['inject'])
        self.assertEqual((self.memory / 'memories.json').read_bytes(), b'existing memory bytes')

    def test_opencode_installs_the_core_brain_changelog_feed(self):
        self.run_install('opencode')
        feed = json.loads((self.target / 'changelogs.d/core-brain.changelog-feed.json').read_text())
        self.assertEqual(feed['source'], 'core-brain')
        self.assertEqual(feed['version'], feed['entries'][0]['version'])
        self.assertFalse((self.target / 'plugins/context-inject/AGENT_CHANGELOG.md').exists())

    def test_opencode_adds_the_guard_section_once_and_keeps_the_users_own(self):
        self.memory.mkdir()
        (self.memory / 'config.json').write_text(json.dumps({'agents': []}))
        self.run_install('opencode')
        actual = json.loads((self.memory / 'config.json').read_text())
        self.assertEqual(actual['agentModelGuard'], {'enabled': True, 'engines': {}})
        self.assertTrue((self.target / 'plugins/agent-model-guard/index.ts').is_file())
        own = {'enabled': True, 'engines': {'SGLang': {'maxDepth': 1, 'maxChildren': 1}}}
        actual['agentModelGuard'] = own
        (self.memory / 'config.json').write_text(json.dumps(actual))
        self.run_install('opencode')
        self.assertEqual(json.loads((self.memory / 'config.json').read_text())['agentModelGuard'], own)

    def test_codex_install_has_no_guard_section(self):
        self.run_install('codex')
        self.assertNotIn('agentModelGuard', json.loads((self.memory / 'config.json').read_text()))
        self.assertFalse((self.target / 'plugins/agent-model-guard').exists())

    def test_codex_merges_config_hooks_and_existing_identity(self):
        self.target.mkdir()
        original = '# keep this comment\nmodel = "example-model"\n[mcp_servers.other]\ncommand = "other-command"\n'
        original += '[mcp_servers."core-brain"]\ncommand = "old"\n[mcp_servers."core-brain".env]\nOLD = "old"\n'
        (self.target / 'config.toml').write_text(original)
        unrelated = {'type': 'command', 'command': 'echo unrelated'}
        old = {'type': 'command', 'command': 'old', 'statusMessage': 'core-brain: original OpenCode automatic layer'}
        (self.target / 'hooks.json').write_text(json.dumps({'custom': 4, 'hooks': {
            'SessionStart': [{'hooks': [unrelated, old]}],
            'Stop': [{'hooks': [unrelated]}]}}))
        self.memory.mkdir()
        (self.memory / 'config.json').write_text(json.dumps({'agents': [
            {'name': 'codex', 'private': True, 'hasGlobalAccess': False}, {'name': 'other'}]}))
        self.run_install()
        config = tomllib.loads((self.target / 'config.toml').read_text())
        self.assertEqual(config['model'], 'example-model')
        self.assertEqual(config['mcp_servers']['other']['command'], 'other-command')
        self.assertIn('# keep this comment', (self.target / 'config.toml').read_text())
        hooks = json.loads((self.target / 'hooks.json').read_text())
        self.assertEqual(hooks['custom'], 4)
        self.assertEqual(hooks['hooks']['Stop'], [{'hooks': [unrelated]}])
        session = [h for group in hooks['hooks']['SessionStart'] for h in group['hooks']]
        self.assertIn(unrelated, session)
        self.assertEqual(sum(h.get('statusMessage', '').startswith('core-brain:') for h in session), 1)
        memory_config = json.loads((self.memory / 'config.json').read_text())
        self.assertEqual(memory_config.get('embedModel'), 'multilingual-minilm',
                         'the model choice must travel with the installation')
        identity = json.loads((self.memory / 'config.json').read_text())['agents'][0]
        self.assertEqual(identity, {'name': 'codex', 'private': True, 'hasGlobalAccess': False, 'inject': True})
        self.assertEqual({p.parent.name for p in self.skills.glob('*/SKILL.md')}, {
            'core-brain-memory', 'core-brain-create-memories', 'core-brain-session-end', 'a-new-brain-storm',
            'clean-code-mode'})
        # No backups (USER, 2026-11-18): git is the archive.
        self.assertFalse(list(self.target.rglob('*.oesc-backup-*')))

    def test_reinstall_is_idempotent(self):
        self.run_install()
        before = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        self.run_install()
        after = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        self.assertEqual(after, before)

    def test_removed_standalone_workflow_option_is_rejected_without_writes(self):
        result = self.run_install('codex', '--brainstorm-only', '--dry-run', success=False)
        self.assertIn('unrecognized arguments', result.stderr)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_codex_suite_preserves_user_instructions_and_installs_brainstorm(self):
        self.target.mkdir()
        config = b'model = "keep-model"\n[mcp_servers.other]\ncommand = "keep-mcp"\n'
        hooks = b'{"hooks":{"Stop":[]}}\n'
        (self.target / 'config.toml').write_bytes(config)
        (self.target / 'hooks.json').write_bytes(hooks)
        instructions = ('Personal header\n<!-- opencode-migration:start -->\n'
                        'Honor the selected methodology. Keep the Tico and Teco rule.\n'
                        'Never restore an excluded MCP.\n<!-- opencode-migration:end -->\nPersonal footer\n')
        (self.target / 'AGENTS.md').write_text(instructions)
        self.run_install('codex', '--dry-run')
        self.assertEqual((self.target / 'AGENTS.md').read_text(), instructions)
        self.assertFalse(self.skills.exists())
        self.run_install()
        installed_config = tomllib.loads((self.target / 'config.toml').read_text())
        self.assertEqual(installed_config['model'], 'keep-model')
        self.assertEqual(installed_config['mcp_servers']['other']['command'], 'keep-mcp')
        self.assertIn('core-brain', installed_config['mcp_servers'])
        self.assertEqual(json.loads((self.target / 'hooks.json').read_text())['hooks']['Stop'], [])
        self.assertTrue(self.memory.exists())
        self.assertEqual((self.target / 'AGENTS.md').read_text(), instructions)
        for name in ['winner.sh', 'reject.sh', 'backup-phase.sh']:
            self.assertEqual((self.skills / 'a-new-brain-storm/scripts' / name).read_bytes(),
                             (ROOT / 'global/codex/skills/a-new-brain-storm/scripts' / name).read_bytes())
        self.assertTrue((self.target / 'helpers/METHODOLOGY_A_NEW_BRAIN_STORM_HELPERS.md').is_file())
        for name in ['BAD_GUY', 'MARKETER', 'MINIMALIST', 'NAME_MAKER']:
            self.assertTrue((self.target / 'roles' / f'BRAIN_STORM_PERSONA_{name}.md').is_file())
        before = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        self.run_install()
        after = {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        self.assertEqual(after, before)

    def test_installed_brainstorm_helpers_preserve_optional_backup_and_archive_winner(self):
        self.run_install()
        directory = self.root / 'workspace/docs/temp/brainstorm-proof'
        personas = ['BAD_GUY', 'MARKETER', 'MINIMALIST', 'NAME_MAKER']
        for name in personas:
            output = directory / 'output' / name
            output.mkdir(parents=True)
            (output / 'delivery.md').write_text('Proposal from ' + name)
        (directory / 'forum.md').write_text('Peer grades')
        (directory / 'votes.md').write_text('Slice vote')
        scripts = self.skills / 'a-new-brain-storm/scripts'
        for _ in range(2):
            result = subprocess.run(['bash', str(scripts / 'backup-phase.sh'), 'slice-1', 'MARKETER', str(directory)],
                                    text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((directory / 'backup/report.md').read_text().count('## slice-1'), 1)
        for _ in range(2):
            result = subprocess.run(['bash', str(scripts / 'winner.sh'), 'MARKETER', str(directory)],
                                    text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for name in personas:
            self.assertEqual((directory / 'backup/slice-1' / name / 'delivery.md').read_text(), 'Proposal from ' + name)
            self.assertEqual((directory / 'output' / name / 'delivery.md').read_text(), 'Proposal from MARKETER')
        for _ in range(2):
            result = subprocess.run(['bash', str(scripts / 'reject.sh'), 'slice-1', 'R1', str(directory)],
                                    text=True, capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        archived = directory / 'reject/slice-1-R1'
        self.assertEqual((archived / 'delivery.md').read_text(), 'Proposal from MARKETER')
        self.assertEqual((archived / 'forum.md').read_text(), 'Peer grades')
        self.assertEqual((archived / 'votes.md').read_text(), 'Slice vote')

    def test_codex_suite_installs_agent_library_and_global_helpers(self):
        self.run_install()
        for source_folder, destination_folder in [('rules', 'roles'), ('helpers', 'helpers')]:
            sources = list((ROOT / 'global/codex' / source_folder).glob('*.md'))
            self.assertTrue(sources, source_folder)
            for source in sources:
                self.assertEqual((self.target / destination_folder / source.name).read_bytes(), source.read_bytes())
        for source in (ROOT / 'global/agents').glob('*.md'):
            self.assertTrue((self.target / 'roles' / source.name).is_file(), source.name)

    def test_one_neutral_copy_becomes_the_files_of_each_cli(self):
        opencode, claude = host_files('opencode'), host_files('claude')
        neutral = {f'{kind}/{path.name}' for kind in ('agents', 'helpers') for path in (ROOT / 'global' / kind).glob('*.md')}
        self.assertEqual(set(opencode), neutral)
        self.assertTrue(set(claude) < neutral)
        self.assertNotIn('agents/DEVELOPER_EXTENDED.md', claude)
        for host, files in (('opencode', opencode), ('claude', claude)):
            for name, data in files.items():
                text = data.decode()
                self.assertNotRegex(text, r'\{\{|<!-- (only|end)|/home/', f'{host} {name}')
                if host == 'claude':
                    self.assertNotIn('opencode', text.lower(), name)
        oracle = claude['agents/ORACLE.md'].decode()
        self.assertTrue(oracle.startswith('---\nname: ORACLE\ndescription: "'))
        self.assertIn('`AskUserQuestion`', oracle)
        self.assertNotIn('`AskUserQuestion`', opencode['agents/ORACLE.md'].decode())
        with self.assertRaises(ValueError):
            render('{{nonsense}}', 'claude', 'x.md')

    def test_opencode_suite_installs_the_generated_agents(self):
        self.run_install('opencode')
        for name, data in host_files('opencode').items():
            self.assertEqual((self.target / name).read_bytes(), data, name)

    def test_fresh_codex_suite_injects_its_installed_oracle(self):
        self.run_install()
        oracle = (ROOT / 'global/codex/rules/ORACLE.md').read_text().rstrip()
        hooks = json.loads((self.target / 'hooks.json').read_text())
        handler = next(handler for entry in hooks['hooks']['SessionStart'] for handler in entry['hooks']
                       if handler.get('statusMessage') == 'context-inject: OESC file context')
        for source in ('startup', 'compact'):
            run = subprocess.run(shlex.split(handler['command']), text=True, capture_output=True, timeout=15,
                                 input=json.dumps({'hook_event_name': 'SessionStart', 'session_id': 'fresh-home', 'source': source}))
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(json.loads(run.stdout)['hookSpecificOutput']['additionalContext'], oracle)

    def test_agent_upgrade_replaces_oracle_without_backup_and_preserves_unmanaged_agents(self):
        roles = self.target / 'roles'
        roles.mkdir(parents=True)
        (roles / 'ORACLE.md').write_text('Previous installed oracle')
        (roles / 'USER_ONLY.md').write_text('Keep this user agent')
        self.run_install()
        self.assertEqual((roles / 'ORACLE.md').read_bytes(), (ROOT / 'global/codex/rules/ORACLE.md').read_bytes())
        self.assertEqual((roles / 'USER_ONLY.md').read_text(), 'Keep this user agent')
        self.assertFalse(list(roles.glob('ORACLE.md.oesc-backup-*')))
        self.assertEqual((roles / 'ORACLE.md').read_bytes(), (ROOT / 'global/codex/rules/ORACLE.md').read_bytes())

    def test_opencode_injector_reads_installed_guides_on_start_and_compaction(self):
        self.run_install('opencode')
        plugin = self.target / 'plugins/context-inject'
        script = """
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
const directory = process.argv[1];
const {default: plugin} = await import(pathToFileURL(directory + '/index.ts'));
let context = [], callback;
const blocks = [];
const dispose = await plugin.setup({session: {
  async get() { return {agent: 'ORACLE'}; }, async context() { return context; },
  async synthetic({text}) { blocks.push(text); },
  async hook(name, fn) { callback = fn; return {dispose() {}}; }
}});
try {
  for (const compact of [false, true]) {
    context = compact ? [{type:'compaction', status:'completed', id:'checkpoint'}] : [];
    blocks.length = 0;
    await callback({sessionID:'installed-layout', prompt:{text:''}});
    const files = JSON.parse(readFileSync(directory + '/config.json', 'utf8')).injections.agents.ORACLE;
    for (const file of files[compact ? 'session.compacted' : 'session.created']) {
      const text = readFileSync(directory + '/' + file, 'utf8').trimEnd();
      if (!blocks.join('\\n\\n').includes(text)) throw Error('Missing installed file: ' + file);
    }
  }
} finally { await dispose(); }
"""
        run = subprocess.run(['node', '--input-type=module', '-e', script, str(plugin)],
                             text=True, capture_output=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)

    def test_context_inject_only_preserves_memory_mcp_and_custom_file_lists(self):
        self.target.mkdir()
        config = b'model = "keep-model"\n[mcp_servers.other]\ncommand = "keep-mcp"\n'
        (self.target / 'config.toml').write_bytes(config)
        self.memory.mkdir()
        (self.memory / 'config.json').write_bytes(b'{"custom":"keep-memory"}\n')
        unrelated = {'type': 'command', 'command': 'keep-hook'}
        (self.target / 'hooks.json').write_text(json.dumps({'hooks': {
            'SessionStart': [{'matcher': 'resume', 'hooks': [unrelated]}]}}))
        adapter = self.target / 'adapters/context-inject'
        adapter.mkdir(parents=True)
        custom = b'{"injections":{"agents":{"codex":{"session.created":[]}}}}\n'
        (adapter / 'config.json').write_bytes(custom)
        self.run_install('codex', '--context-inject-only')
        self.assertEqual((self.target / 'config.toml').read_bytes(), config)
        self.assertEqual((self.memory / 'config.json').read_bytes(), b'{"custom":"keep-memory"}\n')
        self.assertEqual((adapter / 'config.json').read_bytes(), custom)
        self.assertFalse((self.target / 'adapters/core-brain').exists())
        self.assertFalse(self.skills.exists())
        hooks = json.loads((self.target / 'hooks.json').read_text())
        self.assertEqual(hooks['hooks']['SessionStart'][0], {'matcher': 'resume', 'hooks': [unrelated]})
        installed = hooks['hooks']['SessionStart'][-1]
        self.assertEqual(installed['matcher'], '^(startup|clear|compact)$')
        self.assertEqual(installed['hooks'][0]['additionalContextLimit'], 0)
        before = (self.target / 'hooks.json').read_bytes()
        self.run_install('codex', '--context-inject-only')
        self.assertEqual((self.target / 'hooks.json').read_bytes(), before)

    def test_installed_context_hook_loads_oracle_from_selected_codex_home(self):
        (self.target / 'roles').mkdir(parents=True)
        oracle = 'ORACLE pessoal completo — não alterar.\n' + 'Regra inteira.\n' * 3000 + 'ÚLTIMA REGRA\n'
        (self.target / 'roles/ORACLE.md').write_text(oracle)
        self.run_install('codex', '--context-inject-only')
        hooks = json.loads((self.target / 'hooks.json').read_text())
        handler = hooks['hooks']['SessionStart'][-1]['hooks'][0]
        for source in ('startup', 'compact'):
            run = subprocess.run(shlex.split(handler['command']),
                                 input=json.dumps({'hook_event_name': 'SessionStart', 'session_id': 'test', 'source': source}),
                                 text=True, capture_output=True, timeout=15)
            self.assertEqual(run.returncode, 0, run.stderr)
            output = json.loads(run.stdout)
            self.assertEqual(output['hookSpecificOutput']['additionalContext'], oracle.rstrip())

    def test_invalid_existing_configuration_never_partially_installs(self):
        self.target.mkdir()
        for name, content in [('hooks.json', '{invalid'), ('config.toml', '[invalid')]:
            with self.subTest(name=name):
                path = self.target / name
                path.write_text(content)
                self.run_install(success=False)
                self.assertEqual(list(self.target.iterdir()), [path])
                self.assertFalse(self.memory.exists())
                path.unlink()

    def test_disabled_hooks_are_reported_before_writing(self):
        self.target.mkdir()
        (self.target / 'config.toml').write_text('[features]\nhooks = false\n')
        self.run_install(success=False)
        self.assertFalse((self.target / 'adapters').exists())

    def test_installed_mcp_runs_from_paths_with_spaces(self):
        self.run_install()
        server = tomllib.loads((self.target / 'config.toml').read_text())['mcp_servers']['core-brain']
        messages = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05'}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'core_memory', 'arguments': {'op': 'who'}}},
        ]
        run = subprocess.run([server['command'], *server['args']],
                             input=''.join(json.dumps(m) + '\n' for m in messages),
                             text=True, capture_output=True, timeout=20)
        self.assertEqual(run.returncode, 0, run.stderr)
        replies = {r['id']: r for r in map(json.loads, run.stdout.splitlines())}
        self.assertEqual(replies[2]['result']['tools'][0]['name'], 'core_memory')
        self.assertFalse(replies[3]['result'].get('isError'), replies[3])
        self.assertIn('codex', replies[3]['result']['content'][0]['text'])

    @unittest.skipUnless(os.environ.get('OESC_TEST_RUNTIME') and os.environ.get('OESC_TEST_MODELS'),
                         'Set OESC_TEST_RUNTIME and OESC_TEST_MODELS for the real cached model integration')
    def test_hook_and_mcp_share_explicit_memory_environment(self):
        self.run_install('codex', '--runtime-dir', os.environ['OESC_TEST_RUNTIME'],
                         '--models-dir', os.environ['OESC_TEST_MODELS'])
        hooks = json.loads((self.target / 'hooks.json').read_text())
        command = hooks['hooks']['UserPromptSubmit'][0]['hooks'][0]['command']
        event = {'hook_event_name': 'UserPromptSubmit', 'session_id': 'isolated-test',
                 'prompt': 'Always preserve this complete installation test message.'}
        run = subprocess.run(shlex.split(command), input=json.dumps(event), text=True,
                             capture_output=True, timeout=20,
                             env={**os.environ, 'CORE_BRAIN_OFFLINE': '1', 'CORE_BRAIN_EMBEDDER': 'real'})
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('core-brain:auto:v1', run.stdout)
        records = json.loads((self.memory / 'agents/codex/memories.json').read_text())
        self.assertEqual(records[0]['text'], event['prompt'])

    def test_original_engine_files_are_copied_unchanged(self):
        self.run_install()
        original = ROOT / 'global/opencode/plugins/core-brain'
        adapter = self.target / 'adapters/core-brain'
        for name in ['index.ts', 'store.ts', 'types.ts', *['engine/' + p.name for p in (original / 'engine').glob('*.ts')]]:
            self.assertEqual((original / name).read_bytes(), (adapter / name).read_bytes(), name)

    def test_windows_wsl_registration_uses_linux_paths_and_explicit_env(self):
        self.run_install('codex', '--wsl-distro', 'Ubuntu', '--wsl-user', 'test-user')
        server = tomllib.loads((self.target / 'config.toml').read_text())['mcp_servers']['core-brain']
        self.assertEqual(server['command'], 'C:/Windows/System32/wsl.exe')
        self.assertEqual(server['args'][:6], ['-d', 'Ubuntu', '-u', 'test-user', '--exec', 'env'])
        self.assertIn('CORE_BRAIN_HOME=' + str(self.memory), server['args'])
        self.assertTrue(any(str(self.target) in arg for arg in server['args']))

    def test_legacy_installer_defaults_to_opencode_and_accepts_source_destination(self):
        source = self.root / 'source'
        (source / 'plugins').mkdir(parents=True)
        (source / 'custom.txt').write_text('custom overlay')
        result = subprocess.run(['bash', str(ROOT / 'global/opencode/install-global.sh'),
                                 '-s', str(source), '-d', str(self.target),
                                 '--memory-home', str(self.memory)], text=True, capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.target / 'custom.txt').read_text(), 'custom overlay')


if __name__ == '__main__':
    unittest.main(verbosity=2)
