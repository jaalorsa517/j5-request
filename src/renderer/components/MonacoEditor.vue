<script setup lang="ts">
import { shallowRef, watch, computed } from 'vue';
import { VueMonacoEditor } from '@guolao/vue-monaco-editor';
import { useThemeStore } from '@/renderer/stores/theme';
import { LARGE_MONACO_DOCUMENT_BYTES } from '@/shared/utils/responseFormatter';

type Props = {
    modelValue: string;
    language?: string;
    readOnly?: boolean;
};

const props = withDefaults(defineProps<Props>(), {
    language: 'json',
    readOnly: false,
});

const emit = defineEmits<{
    'update:modelValue': [value: string];
    'execute': [];
}>();

const themeStore = useThemeStore();
const editorValue = shallowRef(props.modelValue);

// Sincronizar cambios del padre al editor
watch(() => props.modelValue, (newValue) => {
    if (newValue !== editorValue.value) {
        editorValue.value = newValue;
    }
});

// Emitir cambios del editor al padre
function handleChange(value: string | undefined) {
    const newValue = value ?? '';
    editorValue.value = newValue;
    emit('update:modelValue', newValue);
}

const editorTheme = computed(() => {
    return themeStore.theme === 'dark' ? 'vs-dark' : 'vs';
});

const isLargeDocument = computed(() => {
    return editorValue.value.length >= LARGE_MONACO_DOCUMENT_BYTES;
});

const editorOptions = computed(() => {
    const largeDoc = isLargeDocument.value;
    return {
        automaticLayout: true,
        formatOnPaste: !props.readOnly && !largeDoc,
        formatOnType: !props.readOnly && !largeDoc,
        largeFileOptimizations: true,
        folding: !largeDoc,
        wordWrap: 'off' as const,
        matchBrackets: (largeDoc ? 'never' : 'always') as 'never' | 'always',
        occurrencesHighlight: (largeDoc ? 'off' : 'singleFile') as 'off' | 'singleFile',
        selectionHighlight: !largeDoc,
        links: !largeDoc,
        renderValidationDecorations: (largeDoc ? 'off' : 'editable') as 'off' | 'editable',
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        readOnly: props.readOnly,
        theme: editorTheme.value,
    };
});

function handleMount(editor: any, monaco: any) {
    if (!props.readOnly) {
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
            emit('execute');
        });
    }
}
</script>

<template>
    <div class="monacoEditor">
        <VueMonacoEditor
            v-model:value="editorValue"
            :language="language"
            :options="editorOptions"
            :theme="editorTheme"
            @change="handleChange"
            @mount="handleMount"
        />
    </div>
</template>

<style scoped>
.monacoEditor {
    width: 100%;
    height: 100%;
    min-height: 200px;
}
</style>
