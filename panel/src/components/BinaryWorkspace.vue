<script setup lang="ts">
import { store } from '../store';
import DumpPanel from './DumpPanel.vue';
import SymbolsPanel from './SymbolsPanel.vue';
</script>
<template>
 <section class="binary-workspace" aria-label="二进制分析">
  <nav class="binary-tabs" aria-label="二进制工具" role="tablist">
   <button id="binary-export-tab" role="tab" type="button" :aria-selected="store.view==='dump'" aria-controls="binary-panel" @click="store.view='dump'">解密与导出</button>
   <button id="binary-symbols-tab" role="tab" type="button" :aria-selected="store.view==='symbols'" aria-controls="binary-panel" @click="store.view='symbols'">模块与符号</button>
  </nav>
  <div id="binary-panel" class="binary-panel" role="tabpanel" :aria-labelledby="store.view==='symbols'?'binary-symbols-tab':'binary-export-tab'">
   <SymbolsPanel v-if="store.view==='symbols'" /><DumpPanel v-else />
  </div>
 </section>
</template>
<style scoped>
.binary-workspace{display:flex;flex:1;min-height:0;min-width:0;flex-direction:column;overflow:hidden}.binary-tabs{display:flex;flex:none;gap:24px;padding:8px 20px 0;border-bottom:1px solid var(--line)}.binary-tabs button{border:0;border-bottom:2px solid transparent;padding:14px 0;background:transparent;color:var(--muted);font:inherit;font-size:13px;cursor:pointer}.binary-tabs button[aria-selected=true]{border-bottom-color:var(--ink);color:var(--ink)}.binary-tabs button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}.binary-panel{display:flex;flex:1;min-height:0;min-width:0;overflow:hidden}.binary-panel>:deep(*){min-width:0}.binary-panel :deep(.dumppane){padding:16px 20px;overflow:auto;flex:1;min-height:0}
</style>
