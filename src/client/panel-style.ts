// Styles stay inside the DSH slot. Host tokens take precedence in custom themes.
export const panelStyle = `
.tv-shell {
  --tv-label: var(--dsw-alias-label-primary, light-dark(#1d1d1f,#f5f5f7));
  --tv-muted: var(--dsw-alias-label-secondary, light-dark(#6c6c72,#aaaab2));
  --tv-bg: var(--dsw-alias-bg-base, light-dark(#fff,#1c1c1e));
  --tv-fill: color-mix(in srgb, var(--tv-label) 5.5%, transparent);
  --tv-hairline: color-mix(in srgb, var(--tv-label) 10%, transparent);
  --tv-blue: var(--dsw-alias-state-business-primary,light-dark(#0066d6,#60aaff));
  --tv-green: var(--dsw-alias-state-success-primary, light-dark(#198754,#43d488));
  --tv-pad: 14px;
  container: tvpanel / inline-size; display:flex; flex-direction:column; min-height:0; height:100%;
  color:var(--tv-label); background:var(--tv-bg); font:13px/1.48 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums; text-align:left;
}
.tv-shell[data-compact=true]{--tv-pad:9px}
.tv-shell * {box-sizing:border-box}
.tv-shell button {font-family:inherit;cursor:pointer}
.tv-shell button:disabled{opacity:.5;cursor:default}
.tv-shell button:focus-visible,.tv-shell [role=button]:focus-visible,.tv-shell input[type=checkbox]:focus-visible{
  outline:2px solid var(--tv-blue);outline-offset:2px
}
.tv-tools{display:flex;align-items:center;gap:7px}
.tv-top{padding:var(--tv-pad);border-bottom:1px solid var(--tv-hairline)}
.tv-tabs{flex:1;min-width:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;background:var(--tv-fill);border-radius:10px;padding:3px}
.tv-tabs button,.tv-action,.tv-link,.tv-log button{
  border:0;background:transparent;display:inline-flex;align-items:center;justify-content:center;gap:4px;
  padding:0;color:var(--tv-muted);font-size:12px;line-height:1.4;border-radius:7px;font-weight:500;
}
.tv-tabs button{height:27px;white-space:nowrap}
.tv-tabs button[aria-pressed=true]{color:var(--tv-label);font-weight:600;background:var(--dsw-alias-bg-layer-1,var(--tv-bg));box-shadow:0 1px 3px #0002,0 0 0 .5px #00000009}
.tv-tabs small{font-size:10px;color:var(--tv-muted)}
.tv-tabs i,.tv-dot{width:6px;height:6px;background:#ec8816;border-radius:50%;display:inline-block}
.tv-action{flex:none;width:28px;height:28px;position:relative}
.tv-scope{flex:0 1 150px;grid-template-columns:1fr 1fr}
.tv-action[aria-pressed=true]{color:var(--tv-blue);background:var(--tv-fill)}
.tv-file-summary,.tv-directory{display:flex;align-items:center;gap:9px;color:var(--tv-muted);font-size:11.5px}
.tv-file-summary{flex-wrap:wrap;row-gap:3px}
.tv-file-summary select{background:var(--tv-fill);color:var(--tv-label);font:inherit;border:0;border-radius:7px;padding:4px;max-width:100%}
.tv-file-summary option{background:var(--tv-bg);color:var(--tv-label)}
.tv-files{display:flex;flex-direction:column;gap:8px}
.tv-folders>.tv-directory{background:var(--tv-fill);padding:6px 9px;margin:4px 0}
.tv-folders>div+div{border-top:1px solid var(--tv-hairline)}
.tv-folders [role=button]:hover{background-color:var(--tv-fill)}
.tv-folders [role=button]:focus-visible{outline-offset:-2px}
.tv-directory{width:100%;background:transparent;border:0;padding:3px 6px;border-radius:6px}
.tv-directory:hover{background:var(--tv-fill)}
.tv-directory span:nth-child(2){color:var(--tv-label);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tv-directory span:last-child{margin-left:auto}
.tv-action .tv-dot{position:absolute;right:0;top:2px}
.tv-tabs button:hover,.tv-action:hover{background:var(--tv-fill);color:var(--tv-label)}
.tv-search{display:flex;align-items:center;background:var(--tv-fill);color:var(--tv-muted);padding:0 6px 0 10px;gap:6px;border-radius:9px;margin-top:10px;height:32px;font-size:11px}
.tv-search:focus-within{box-shadow:0 0 0 2px color-mix(in srgb,var(--tv-blue) 60%,transparent)}
.tv-search input{border:0;outline:0;background:transparent;padding:0;color:var(--tv-label);min-width:0;flex:1;font:inherit;font-size:12px}
.tv-search .tv-action{width:21px;height:24px}
.tv-search input::placeholder{color:var(--tv-muted)}
.tv-body{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;padding:var(--tv-pad);overflow-wrap:anywhere}
.tv-hero{display:flex;gap:15px;align-items:center;padding:8px 3px 18px}
.tv-hero strong{display:block;font-size:16px;line-height:1.45;letter-spacing:-.2px;font-weight:600;margin:3px 0}
.tv-hero small,.tv-note,.tv-group small{display:block;font-size:11.5px;color:var(--tv-muted)}
.tv-ring{width:60px;height:60px;flex:none;display:grid;place-items:center;position:relative;font-weight:600;font-size:14px}
.tv-ring svg{position:absolute;inset:0;width:100%;height:100%}
.tv-heading{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:600;margin:0 2px 8px;gap:6px}
.tv-heading>small{font-size:11px;color:var(--tv-muted);font-weight:400}
.tv-group{border:1px solid var(--tv-hairline);border-radius:13px;padding:0 var(--tv-pad);margin:0 0 17px;list-style:none}
.tv-group>li,.tv-group>label,.tv-stats>div{display:flex;align-items:center;gap:10px;padding:10px 0;min-height:36px}
.tv-group>*+*{border-top:1px solid var(--tv-hairline)}
.tv-group>label,.tv-stats>div{justify-content:space-between;font-size:12px}
.tv-group>label{cursor:pointer}
.tv-group small{margin-top:3px}
.tv-stats{margin-bottom:7px}
.tv-stats dd{color:var(--tv-muted);margin:0}
.tv-steps>li{font-size:12.5px;align-items:baseline}
.tv-steps>li[data-status=done],.tv-steps>li[data-status=skipped]{color:var(--tv-muted)}
.tv-steps>li[data-status=in_progress]{font-weight:600}
.tv-steps>li[data-active=true]{background:color-mix(in srgb,#f5a623 15%,transparent)}
.tv-step{width:16px;height:16px;border-radius:50%;border:1.5px solid var(--tv-hairline);align-self:flex-start;display:grid;place-items:center;flex:none;margin-top:1px;font-size:11px;font-weight:700;line-height:1}
.tv-step[data-status=done]{background:var(--tv-green);border:0;color:white}
.tv-step[data-status=in_progress]{border:1.5px solid var(--tv-blue);color:var(--tv-blue)}
.tv-step[data-status=failed]{border-color:#e44;color:#e44}
.tv-log{margin-top:18px;border-top:1px solid var(--tv-hairline)}
.tv-log button{display:flex;width:100%;justify-content:space-between;gap:8px;padding:12px 1px}
.tv-log b{color:var(--tv-label);font-weight:600}
.tv-log ol{list-style:none;padding:0;margin:0;font-size:12px}
.tv-log li{display:flex;gap:12px;padding:5px 0}
.tv-log time{color:var(--tv-muted);font-size:11px;flex:none}
.tv-link{color:var(--tv-blue);min-height:24px}
.tv-release{background:var(--tv-fill);width:100%;padding:9px;border-radius:10px}
.tv-note{margin:6px 2px 16px;line-height:1.6}
.tv-switch{appearance:none;width:34px;height:20px;flex:none;margin:0;border-radius:14px;background:color-mix(in srgb,var(--tv-muted) 32%,transparent);border:none;cursor:pointer}
.tv-switch:checked{background:var(--tv-green)}
.tv-switch:before{content:"";display:block;width:16px;height:16px;margin:2px;background:white;border-radius:50%;box-shadow:0 1px 3px #0002}
.tv-switch:checked:before{transform:translateX(14px)}
.tv-shell[data-compact=true] .tv-group>*{padding:6px 0;min-height:28px}
.tv-shell[data-compact=true] .tv-ring{width:48px;height:48px;font-size:12px}
.tv-shell[data-compact=true] .tv-hero{padding:3px 2px 10px}
.tv-shell[data-compact=true] .tv-search{height:28px;margin-top:6px}
@container tvpanel (max-width:315px){.tv-tabs small{display:none}.tv-body,.tv-top{padding:9px}.tv-tools{gap:4px}.tv-hero{gap:10px}}
@media (prefers-reduced-motion:reduce){.tv-shell *{transition:none!important}}
`
