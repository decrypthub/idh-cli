<script setup lang="ts">
import { computed } from 'vue';
import { HelpCircleOutline, OpenOutline } from '@vicons/ionicons5';
import { store } from '../store';
import { SUPPORT_LINKS } from '../support';
import ravenUrl from '../assets/raven.svg';
import fontLicense from '../assets/fonts/OFL.txt?raw';
const show = computed({get:()=>store.helpOpen,set:value=>{store.helpOpen=value;}});
</script>
<template>
 <n-tooltip trigger="hover"><template #trigger><n-button quaternary circle size="small" aria-label="帮助与关于" @click="show=true"><template #icon><n-icon size="19" :component="HelpCircleOutline" /></template></n-button></template>帮助与关于</n-tooltip>
 <n-modal v-model:show="show" preset="card" title="帮助与关于" aria-label="帮助与关于" class="help-modal ui-window" :style="{width:'min(440px,calc(100vw - 24px))',maxHeight:'calc(100dvh - 48px)'}" :content-style="{overflow:'auto'}">
  <div class="help-product"><img :src="ravenUrl" alt=""><div><h2>iOS DecryptHub</h2><p>iOS 运行时分析工具</p></div></div>
  <div class="help-links"><a v-for="item in SUPPORT_LINKS" :key="item.label" :href="item.url" target="_blank" rel="noopener noreferrer"><span><strong>{{item.label}}</strong><small>{{item.hint}}</small></span><n-icon :component="OpenOutline" /></a></div>
  <footer class="help-footer"><span>© 2026 taisuii</span><span>MIT License</span></footer>
  <details class="font-license"><summary>开源字体许可证</summary><pre>{{fontLicense}}</pre></details>
 </n-modal>
</template>
<style scoped>
.help-product{display:flex;align-items:center;gap:14px;margin:0 0 22px}.help-product img{width:40px;height:40px;border-radius:10px}.help-product h2{margin:0;font-size:17px;color:var(--ink);font-weight:600}.help-product p{margin:5px 0 0;font-size:12px;color:var(--muted)}.help-links{display:grid;gap:4px}.help-links a{display:flex;align-items:center;justify-content:space-between;gap:16px;text-decoration:none;color:var(--ink);padding:13px 12px;border-radius:8px;transition:background .15s}.help-links a:hover,.help-links a:focus-visible{background:var(--surface-2)}.help-links a>span{display:grid;gap:4px}.help-links strong{font-size:13px;font-weight:550}.help-links small,.help-links .n-icon{font-size:12px;color:var(--muted)}.help-footer{margin-top:20px;padding-top:15px;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:12px;color:var(--muted);font-size:11px}.font-license{margin-top:12px;font-size:11px;color:var(--muted)}.font-license pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto}
</style>
