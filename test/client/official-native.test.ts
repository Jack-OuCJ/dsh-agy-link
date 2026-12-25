import '../helpers/client-render.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, mount, registerDomHooks, setGlobal } from '../helpers/client-dom-harness.ts';
import { BtwDock } from '../../src/client/btw.ts';
import { zh, type AgyLocaleKey } from '../../src/client/locales.ts';
import { toolSeatFor } from '../../src/client/orchestration/seats.ts';
import { installOrchestrationTab } from '../../src/client/orchestration/tab.ts';
import { createSessionStatus } from '../../src/client/sections/SessionStatus.ts';
import { createSettingsSection } from '../../src/client/sections/SettingsSection.ts';
import { publishStatusSnapshot, startStatusPolling, type StatusPayload } from '../../src/client/status.ts';
import { TranslateAction } from '../../src/client/translate-state.ts';

registerDomHooks();
const locale = {
	subscribe: () => () => {},
	bind: () => (key: AgyLocaleKey, params?: Record<string, unknown>) =>
		(zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name])),
};
const Settings = createSettingsSection(locale);
const Header = createSessionStatus(locale, Settings);

function mockHost(status: StatusPayload) {
	const urls: string[] = [];
	const writes: unknown[] = [];
	publishStatusSnapshot(status);
	setGlobal('fetch', async (url: string, init?: { body?: string }) => {
		urls.push(url);
		if (url.endsWith('/config')) {
			const payload = JSON.parse(init?.body ?? '{}');
			writes.push(payload);
			if (payload.key === 'runtimeMode') status = { ...status, pendingRuntimeMode: payload.value };
		}
		return { ok: true, status: 200, json: async () => url.endsWith('/status') ? status : { ok: true } };
	});
	return { urls, writes, restart(next: StatusPayload) { status = next; publishStatusSnapshot(status); } };
}

function modeButton(container: HTMLElement, name: string) {
	const button = Array.from(container.querySelectorAll('button')).find((el) => el.textContent === name);
	assert.ok(button, `missing ${name}`);
	return button;
}

test('mode switch saves through /config, distinguishes current from pending, and switches back', async () => {
	const { writes, restart } = mockHost({ runtimeMode: 'managed' });
	const { root, container } = await mount(createElement(Settings));
	try {
		assert.ok(container.querySelector('#agy-tab-accounts'));
		await act(() => modeButton(container, '官方直连').click());
		assert.deepEqual(writes, [{ key: 'runtimeMode', value: 'official_native' }]);
		assert.match(container.textContent!, /重启 DSH 后切换到「官方直连」/);
		assert.ok(container.querySelector('#agy-tab-accounts'), 'managed still running');
		await act(() => restart({ runtimeMode: 'official_native', catalogModels: [{ id: 'demo', name: 'Demo' }] }));
		assert.equal(container.querySelector('#agy-tab-accounts'), null);
		assert.match(container.textContent!, /agy acp --login/);
		for (const label of ['config.permissionMode', 'config.mcpBridge', 'config.showHeaderBadge', 'config.enhanceMediaLinks'] as const) {
			assert.ok(container.textContent!.includes(zh[label]), label);
		}
		assert.ok(container.textContent!.includes('Demo'));
		for (const label of ['account.add', 'config.poolWideCatalog', 'auth.tokenTab', 'config.transport', 'config.builtInMediaPreviewOnly'] as const) {
			assert.ok(!container.textContent!.includes(zh[label]), label);
		}
		await act(() => modeButton(container, '账号管理').click());
		assert.deepEqual(writes[1], { key: 'runtimeMode', value: 'managed' });
		assert.match(container.textContent!, /重启 DSH 后切换到「账号管理」/);
		assert.equal(container.querySelector('#agy-tab-accounts'), null, 'native remains active until restart');
	} finally { await act(() => root.unmount()); }
});

test('startup does not display cached managed settings or probe old routes before /status confirms the mode', async () => {
	publishStatusSnapshot({ runtimeMode: 'managed', pendingRuntimeMode: 'official_native' });
	const urls: string[] = [];
	let confirm!: () => void;
	const ready = new Promise<void>(resolve => { confirm = resolve; });
	setGlobal('fetch', async (url: string) => {
		urls.push(url);
		await ready;
		return { ok: true, status: 200, json: async () => ({ runtimeMode: 'official_native' }) };
	});
	startStatusPolling();
	const { root, container } = await mount(createElement('div', { children: [Settings, Header, TranslateAction, BtwDock]
		.map((component, key) => createElement(component, { key, sessionId: 's', messageId: 'm' })) }));
	try {
		toolSeatFor('startup', 1);
		assert.equal(container.querySelector('#agy-tab-accounts'), null);
		assert.doesNotMatch(container.textContent!, /AGY \(0\)/);
		await act(confirm);
		assert.match(container.textContent!, /agy acp --login/);
		assert.deepEqual(urls.filter(url => !/\/plugins\/agy-link\/(status|session-view)(\?|$)/.test(url)), []);
	} finally { confirm(); await act(() => root.unmount()); }
});

test('native lock and header do not claim a missing account; managed-only chat probes stay off', async () => {
	const { urls, writes } = mockHost({ runtimeMode: 'official_native', runtimeModeLocked: true });
	const props = { sessionId: 'session', messageId: 'reply' };
	const { root, container } = await mount(createElement('div', { children: [Settings, Header, TranslateAction, BtwDock]
		.map((component, key) => createElement(component, { ...props, key })) }));
	try {
		toolSeatFor('native-run', 1);
		assert.deepEqual(urls.filter(url => !/\/plugins\/agy-link\/(status|session-view)(\?|$)/.test(url)), []);
		assert.match(container.textContent!, /DSH_AGY_RUNTIME_MODE/);
		assert.match(container.querySelector('.agy-session-status-btn')!.textContent!, /官方直连/);
		assert.ok(!container.textContent!.includes(zh['status.needsAuth']));
		const button = modeButton(container, '账号管理');
		assert.equal(button.disabled, true);
		await act(() => button.click());
		assert.deepEqual(writes, []);
	} finally { await act(() => root.unmount()); }
});

test('native onboarding reports safe diagnostics and only exposes supported controls', async () => {
	const native = { runtimeMode: 'official_native', mcpBridge: true, dormantReason: 'sensitive-diagnostic' } as const;
	const { writes, restart } = mockHost({ ...native, bin: null });
	const { root, container } = await mount(createElement(Settings));
	try {
		assert.match(container.textContent!, /未找到 agy/);
		assert.doesNotMatch(container.textContent!, /sensitive-diagnostic|子代理计数/);
		await act(() => restart({ ...native, enabled: false }));
		assert.match(container.textContent!, /已停用/);
		await act(() => restart({ ...native, nativeDiscoveryFailed: true }));
		assert.match(container.textContent!, /未能读取模型列表/);
		assert.doesNotMatch(container.textContent!, /sensitive-diagnostic/);
		await act(() => modeButton(container, zh['config.mcpScopeHostOnly']).click());
		assert.deepEqual(writes, [{ key: 'mcpBridgeScope', value: 'host-only' }]);
		assert.equal(container.querySelector('input'), null);
	} finally { await act(() => root.unmount()); }
});

test('orchestration tab waits for the live host even when managed status matches cache, then disappears in native', async () => {
	publishStatusSnapshot({ runtimeMode: 'managed' });
	setGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ runtimeMode: 'managed' }) }));
	startStatusPolling();
	let registrations = 0;
	let dispose!: () => void;
	installOrchestrationTab({
		effect: (setup: () => () => void) => { dispose = setup(); },
		sidebarRightTabs: { register: () => { registrations++; return () => { registrations--; }; } },
		slots: { inject: (_: string, setup: () => () => void) => setup(), register: () => () => {} },
	});
	try {
		assert.equal(registrations, 0);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(registrations, 1);
		publishStatusSnapshot({ runtimeMode: 'official_native' });
		assert.equal(registrations, 0);
	} finally { dispose(); }
});
