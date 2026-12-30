<script setup lang="ts">
import { reactive, ref, toRef, watch } from 'vue';
import type { AppLang, AppTheme, MediaSettings } from '../../../utils/types';
import { useModalDialog } from '../composables/useDialog';

const props = defineProps<{
  open: boolean;
  settings: MediaSettings;
  t: (key: string) => string;
}>();

const emit = defineEmits<{
  close: [];
  save: [next: Partial<MediaSettings>];
}>();

const dialogRef = ref<HTMLDialogElement | null>(null);
useModalDialog(dialogRef, toRef(props, 'open'), () => emit('close'));

const form = reactive({
  lang: 'zh-CN' as AppLang,
  theme: 'auto' as AppTheme,
  enabled: true,
  onlyActiveTab: true,
  onlyActivePlayback: true,
  showBadge: true,
  soundEnabled: true,
  notifyEnabled: true,
  hideSegments: true,
  useFilenameTemplate: true,
  autoRemuxToMp4: true,
  targetContainer: 'mp4' as 'mp4' | 'original',
  transcodeToH264: false,
  minSizeKb: 0,
  filenameTemplate: '',
  customExtText: '',
  ignoredHostsText: ''
});

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    form.lang = props.settings.lang || 'zh-CN';
    form.theme = props.settings.theme || 'auto';
    form.enabled = props.settings.enabled !== false;
    form.onlyActiveTab = props.settings.onlyActiveTab !== false;
    form.onlyActivePlayback = props.settings.onlyActivePlayback !== false;
    form.showBadge = props.settings.showBadge !== false;
    form.soundEnabled = props.settings.soundEnabled !== false;
    form.notifyEnabled = props.settings.notifyEnabled !== false;
    form.hideSegments = Boolean(props.settings.hideSegments);
    form.useFilenameTemplate = props.settings.useFilenameTemplate !== false;
    form.autoRemuxToMp4 = props.settings.autoRemuxToMp4 !== false;
    form.targetContainer = props.settings.targetContainer || 'mp4';
    form.transcodeToH264 = Boolean(props.settings.transcodeToH264);
    form.minSizeKb = Math.round((props.settings.minSize || 0) / 1024);
    form.filenameTemplate = props.settings.filenameTemplate || '';
    form.customExtText = (props.settings.customExtensions || []).join(', ');
    form.ignoredHostsText = (props.settings.ignoredHosts || []).join(', ');
  }
);

function handleSave() {
  const customExtensions = form.customExtText
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
  const ignoredHosts = form.ignoredHostsText
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
  emit('save', {
    lang: form.lang,
    theme: form.theme,
    enabled: form.enabled,
    onlyActiveTab: form.onlyActiveTab,
    onlyActivePlayback: form.onlyActivePlayback,
    showBadge: form.showBadge,
    soundEnabled: form.soundEnabled,
    notifyEnabled: form.notifyEnabled,
    hideSegments: form.hideSegments,
    useFilenameTemplate: form.useFilenameTemplate,
    autoRemuxToMp4: form.autoRemuxToMp4,
    targetContainer: form.targetContainer,
    transcodeToH264: form.transcodeToH264,
    minSize: Math.max(0, Number(form.minSizeKb) || 0) * 1024,
    filenameTemplate: form.filenameTemplate.trim(),
    customExtensions,
    ignoredHosts
  });
}
</script>

<template>
  <dialog ref="dialogRef" class="modal-dialog" closedby="any" aria-labelledby="settings-dialog-title">
    <div class="modal-header">
      <h1 id="settings-dialog-title">{{ t('settingsTitle') }}</h1>
      <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')">&times;</button>
    </div>
    <div class="modal-body">
      <div class="settings-section">
        <div class="settings-section-title">{{ t('secBasic') }}</div>
        <div class="setting-row">
          <span>{{ t('setLang') }}</span>
          <select v-model="form.lang" class="input" style="width: auto; padding: 4px 10px">
            <option value="zh-CN">简体中文</option>
            <option value="en">English</option>
          </select>
        </div>
        <div class="setting-row">
          <span>{{ t('setTheme') }}</span>
          <select v-model="form.theme" class="input" style="width: auto; padding: 4px 10px">
            <option value="auto">{{ t('themeAuto') }}</option>
            <option value="light">{{ t('themeLight') }}</option>
            <option value="dark">{{ t('themeDark') }}</option>
          </select>
        </div>
        <label class="setting-row">
          <span>{{ t('setEnabled') }}</span>
          <span class="switch">
            <input v-model="form.enabled" type="checkbox" role="switch" switch />
            <span class="slider"></span>
          </span>
        </label>
        <label class="setting-row">
          <span>{{ t('setOnlyActiveTab') }}</span>
          <span class="switch">
            <input v-model="form.onlyActiveTab" type="checkbox" role="switch" switch />
            <span class="slider"></span>
          </span>
        </label>
        <label class="setting-row">
          <span>{{ t('setBadge') }}</span>
          <span class="switch">
            <input v-model="form.showBadge" type="checkbox" role="switch" switch />
            <span class="slider"></span>
          </span>
        </label>
        <label class="setting-row">
          <span>{{ t('setSound') }}</span>
          <span class="switch">
            <input v-model="form.soundEnabled" type="checkbox" role="switch" switch />
            <span class="slider"></span>
          </span>
        </label>
        <label class="setting-row">
          <span>{{ t('setNotify') }}</span>
          <span class="switch">
            <input v-model="form.notifyEnabled" type="checkbox" role="switch" switch />
            <span class="slider"></span>
          </span>
        </label>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">{{ t('secTranscode') }}</div>
        <div class="setting-item">
          <div class="setting-row">
            <span>{{ t('setTargetContainer') }}</span>
            <select v-model="form.targetContainer" class="input" style="width: auto; padding: 4px 10px">
              <option value="mp4">{{ t('setTargetContainerMp4') }}</option>
              <option value="original">{{ t('setTargetContainerOriginal') }}</option>
            </select>
          </div>
          <p class="setting-desc">{{ t('setTargetContainerDesc') }}</p>
        </div>
        <div class="setting-item">
          <label class="setting-row">
            <span>{{ t('setAutoRemuxMp4') }}</span>
            <span class="switch">
              <input v-model="form.autoRemuxToMp4" type="checkbox" role="switch" switch />
              <span class="slider"></span>
            </span>
          </label>
          <p class="setting-desc">{{ t('setAutoRemuxMp4Desc') }}</p>
        </div>
        <div class="setting-item">
          <label class="setting-row">
            <span>{{ t('setTranscodeH264') }}</span>
            <span class="switch">
              <input v-model="form.transcodeToH264" type="checkbox" role="switch" switch />
              <span class="slider"></span>
            </span>
          </label>
          <p class="setting-desc">{{ t('setTranscodeH264Desc') }}</p>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-title">{{ t('secAdvanced') }}</div>
        <div class="setting-item">
          <label class="setting-row">
            <span>{{ t('setOnlyActivePlayback') }}</span>
            <span class="switch">
              <input v-model="form.onlyActivePlayback" type="checkbox" role="switch" switch />
              <span class="slider"></span>
            </span>
          </label>
          <p class="setting-desc">{{ t('setOnlyActivePlaybackDesc') }}</p>
        </div>
        <div class="setting-item">
          <label class="setting-row">
            <span>{{ t('setHideSegments') }}</span>
            <span class="switch">
              <input v-model="form.hideSegments" type="checkbox" role="switch" switch />
              <span class="slider"></span>
            </span>
          </label>
          <p class="setting-desc">{{ t('setHideSegmentsDesc') }}</p>
        </div>
        <div class="setting-item">
          <label class="setting-row">
            <span>{{ t('setUseTemplate') }}</span>
            <span class="switch">
              <input v-model="form.useFilenameTemplate" type="checkbox" role="switch" switch />
              <span class="slider"></span>
            </span>
          </label>
          <p class="setting-desc">{{ t('setUseTemplateDesc') }}</p>
        </div>
        <div class="setting-field">
          <label for="setMinSize">{{ t('setMinSize') }}</label>
          <input id="setMinSize" v-model.number="form.minSizeKb" type="number" min="0" step="1" class="input" />
          <div style="display: flex; gap: 6px; flex-wrap: wrap">
            <button
              v-for="p in ([
                { label: t('minSizePresetAll'), kb: 0 },
                { label: '500 KB', kb: 500 },
                { label: '1 MB', kb: 1024 },
                { label: '5 MB', kb: 5120 }
              ] as const)"
              :key="p.kb"
              type="button"
              class="btn btn-xs"
              :class="{ 'btn-primary': form.minSizeKb === p.kb }"
              @click="form.minSizeKb = p.kb"
            >
              {{ p.label }}
            </button>
          </div>
          <p class="setting-desc">{{ t('setMinSizeDesc') }}</p>
        </div>
        <div class="setting-field">
          <label for="setFilenameTemplate">{{ t('setTemplate') }}</label>
          <input id="setFilenameTemplate" v-model="form.filenameTemplate" type="text" placeholder="{title}_{res}_{time}" class="input" />
          <p class="setting-desc">{{ t('setTemplateDesc') }}</p>
        </div>
        <div class="setting-field">
          <label for="setCustomExt">{{ t('setCustomExt') }}</label>
          <input id="setCustomExt" v-model="form.customExtText" type="text" placeholder="dat, m4b" class="input" />
          <p class="setting-desc">{{ t('setCustomExtDesc') }}</p>
        </div>
        <div class="setting-field">
          <label for="setIgnoredHosts">{{ t('setIgnoredHosts') }}</label>
          <input id="setIgnoredHosts" v-model="form.ignoredHostsText" type="text" placeholder="example.com, ads.site" class="input" />
          <p class="setting-desc">{{ t('setIgnoredHostsDesc') }}</p>
        </div>
      </div>

      <div class="privacy-note">
        <svg class="privacy-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
        <span>{{ t('privacyLocalNote') }}</span>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-primary btn-sm" @click="handleSave">{{ t('saveSettings') }}</button>
      </div>
    </div>
  </dialog>
</template>
