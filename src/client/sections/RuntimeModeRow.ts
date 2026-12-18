import type { RuntimeMode } from '../../common/types/config.ts';
import { h } from '../react.ts';
import { S } from '../styles.ts';
import { Button } from '../ui/Button.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { segGroup } from '../ui/SegGroup.ts';
import type { RuntimeControlsProps } from './RuntimeControlsRows.ts';

export function renderRuntimeModeRow({ t, status, loadingAction, setCfg }: RuntimeControlsProps): unknown {
	const current = status.runtimeMode;
	if (!current) return null; // Older hosts cannot write runtimeMode.
	const selected = status.pendingRuntimeMode ?? current;
	const native = current === 'official_native';
	const warning = !native ? null : status.enabled === false ? t('runtime.disabled')
		: status.bin === null ? t('runtime.missingCli')
		: status.nativeDiscoveryFailed ? t('runtime.discoveryFailed') : null;
	const label = (mode: RuntimeMode) => t(mode === 'official_native' ? 'runtime.native' : 'runtime.managed');
	return h('div', { style: S.sectionCard },
		h(Row, {
			left: rowCaption(t('runtime.label')),
			right: segGroup((['managed', 'official_native'] as const).map(mode => h(Button, {
				key: mode,
				variant: selected === mode ? 'segActive' : 'seg',
				'aria-pressed': selected === mode,
				disabled: status.runtimeModeLocked || loadingAction === 'config:runtimeMode' || selected === mode,
				onClick: () => void setCfg('runtimeMode', mode),
			}, label(mode)))),
		}),
		h('div', { style: S.muted, role: 'status' }, status.runtimeModeLocked ? t('runtime.locked')
			: selected === current ? t('runtime.hint') : t('runtime.pending', { current: label(current), target: label(selected) })),
		warning ? h('div', { role: 'alert', style: { fontSize: '12px', color: 'var(--agy-danger-text)' } }, warning) : null,
		(native || selected === 'official_native') && (!native || (status.bin !== null && status.enabled !== false))
			? h('div', { style: { fontSize: '12px', color: 'var(--agy-text-primary)' } }, t('runtime.login')) : null,
	);
}
