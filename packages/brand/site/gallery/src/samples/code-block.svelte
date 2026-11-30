<script lang="ts">
 import * as CodeBlock from '$lib/registry/ui/code-block/index.js';
 import { Button } from '$lib/registry/ui/button/index.js';
 import { Icon } from '$lib/components/icon';
 import syntax from '../syntax-samples.json';
 import brandMeta from '$brand-dist/meta.json';
 let wrap = $state(false);
 let language = $state('typescript');
 const fixture = $derived(syntax.fixtures.find(f => f.id === language)!);
 const lines = $derived(syntax.samples[language as keyof typeof syntax.samples]);
 const keyedLines = $derived.by(() => {
  const seen: Record<string, number> = {};
  return lines.map((line) => {
   const text = line.map((token) => token.content).join('');
   const count = seen[text] ?? 0;
   seen[text] = count + 1;
   return { line, key: `${language}:${text}:${count}` };
  });
 });
 const roles = [
  {key:'keyword', label:'Keywords'}, {key:'string', label:'Strings'},
  {key:'name', label:'Names & types'}, {key:'literal', label:'Values'},
  {key:'comment', label:'Comments'}
 ] as const;
</script>

<div class="syntax-study">
 <div class="syntax-description"><strong>Moss &amp; clay</strong><p>A restrained palette for code, with the same colour roles in light and dark appearances.</p></div>
 <label class="syntax-language">Language<select bind:value={language} aria-label="Code language">{#each syntax.fixtures as f (f.id)}<option value={f.id}>{f.label}</option>{/each}</select></label>
 <CodeBlock.Root>
  <CodeBlock.Header>
   <CodeBlock.Title>{fixture.filename}</CodeBlock.Title>
   <CodeBlock.Actions><Button variant="ghost" size="icon-xs" aria-label="Wrap code lines" aria-pressed={wrap} onclick={()=>wrap=!wrap}><Icon name="list"/></Button><CodeBlock.CopyButton value={fixture.code}/></CodeBlock.Actions>
  </CodeBlock.Header>
  <CodeBlock.Content {wrap} lineNumbers>{#each keyedLines as item (item.key)}<CodeBlock.Line code={item.line}/>{/each}</CodeBlock.Content>
  <CodeBlock.Footer>Moss &amp; clay · {brandMeta.mono}</CodeBlock.Footer>
 </CodeBlock.Root>
 <div class="syntax-key" aria-label="Syntax colour roles">{#each roles as role (role.key)}<span><i style:background={`var(--syntax-${role.key})`} aria-hidden="true"></i>{role.label}</span>{/each}</div>
 <p class="syntax-note">Muted colour gives code structure. Pacific and lavender stay with links. Each syntax colour passes 4.5:1 against its code surface in both appearances.</p>
 <details class="syntax-diff"><summary>Added and removed lines</summary><div>
  <CodeBlock.Root><CodeBlock.Header><CodeBlock.Title>Example change</CodeBlock.Title></CodeBlock.Header><CodeBlock.Content>
   <CodeBlock.Line code="visibility: 'private'" variant="removed"/>
   <CodeBlock.Line code="visibility: 'public'" variant="added"/>
  </CodeBlock.Content><CodeBlock.Footer>+ / − markers accompany semantic colour.</CodeBlock.Footer></CodeBlock.Root>
 </div></details>
 <p class="syntax-note">Moss &amp; clay is the shared code theme. The colours and portable Shiki themes are generated from the brand contract.</p>
</div>

<style>
 .syntax-study{width:100%;max-width:calc(var(--space-24) * 8 + var(--space-12) + var(--space-2));min-width:0}
 .syntax-description{font-size:var(--toast-font-size);line-height:calc(var(--space-6) / var(--space-4));margin-bottom:var(--space-4)}
 .syntax-description strong{font-weight:500}.syntax-description p{color:var(--muted-foreground);margin:var(--space-1) 0 0}
 .syntax-language{font-size:var(--toast-font-size);font-weight:500;display:flex;align-items:center;gap:var(--space-3);margin-bottom:var(--space-3)}
 .syntax-language select{border:1px solid var(--input);border-radius:var(--radius);padding:var(--space-2) var(--space-8) var(--space-2) var(--space-3);background:var(--background);color:var(--foreground);min-height:var(--control-height);max-width:100%}
 .syntax-key{display:flex;flex-wrap:wrap;gap:var(--space-2) var(--space-4);margin-top:var(--space-4);font-size:var(--toast-font-size);color:var(--muted-foreground)}
 .syntax-key span{display:flex;align-items:center;gap:var(--space-2)}.syntax-key i{display:block;width:var(--space-2);height:var(--space-2);border-radius:var(--radius)}
 .syntax-note{font-size:var(--toast-font-size);line-height:calc(var(--space-6) / var(--space-4));color:var(--muted-foreground);margin:var(--space-4) 0 0}
 .syntax-diff{font-size:var(--toast-font-size);margin-top:var(--space-6);border-top:1px solid var(--border);padding-top:var(--space-4)}
 .syntax-diff summary{cursor:pointer;min-height:var(--target-compact)}.syntax-diff>div{margin-top:var(--space-3)}
</style>
