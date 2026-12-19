/* ============================================================
 * 野人量化 · 界面渲染
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("ui",["util","engine","pf","kline"]);

  const U = YB.util, E = YB.engine;
  const esc = U.escapeHtml;

  function membershipHtml(x) {
    const concepts=E.conceptsOf(x), ind=E.originalIndustry(x);
    if (!concepts.length && (!ind || ind==='其他')) return '';
    const chips=concepts.map(c=>'<button class="tag" data-sector="'+esc(c.name)+'" title="'+esc(c.asOf+' · 同花顺涨停样本'+(c.stale?' · 缓存待更新':''))+'">'+esc(c.name)+(c.name===x.industry?' · 主展示':'')+'</button>');
    if (ind && ind!=='其他') chips.push('<button class="tag" data-sector="'+esc(E.industrySector(x))+'">行业 · '+esc(ind)+'</button>');
    return '<div class="membership-tags">'+chips.join('')+'</div>'+(concepts.length
      ? '<div class="footer-note membership-source">同花顺涨停样本 · '+esc(concepts[0].asOf)+(concepts.some(c=>c.stale)?' · 缓存待更新':'')+'</div>':'');
  }
  function alertHtml(r) {
    if (!r) return '';
    const pct=v=>(v>=0?'+':'')+(v*100).toFixed(2)+'%';
    const observed=r.gain3!=null?'3日价格涨幅 '+pct(r.gain3)+'；':'';
    if (r.state!=='estimate' || r.dev3==null) return '<div class="notice">'+esc(observed+'异动参考待确认：'+(r.reason||'缺对齐数据'))+'</div>';
    const values=['3日 '+pct(r.dev3)+' / 参考线 '+Math.round(r.line3*100)+'%'];
    if (r.dev10!=null) values.push('10日 '+pct(r.dev10)+' / 100%');
    if (r.dev30!=null) values.push('30日 '+pct(r.dev30)+' / 200%');
    return '<div class="notice">'+(r.provisional?'盘中偏离估算':'偏离估算')+' · '+esc(r.benchmark.benchmarkName)+' · '+esc(r.quoteTime || r.asOf)+'<br>'+esc(values.join('；'))+
      '<br>'+esc(r.severe?'达到严重异动涨幅参考值，需核公告':r.upperCrossed?'达到3日涨幅参考值，需核公告':r.lowerCrossed?'达到下跌偏离参考值，需核公告':'距3日上涨参考线 '+r.room3.toFixed(2)+' 个百分点')+
      '<br><small>'+esc(r.caveat)+'</small></div>';
  }

  /* ---------------- 图标 ---------------- */
  const ICON = {
    market: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l5-6 4 3 5-7 4 4"/><path d="M3 21h18"/></svg>',
    picks: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16"/><path d="M4 12h10"/><path d="M4 18h6"/><circle cx="18" cy="16" r="3"/></svg>',
    portfolio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7.5" width="18" height="12.5" rx="2.5"/><path d="M8.5 7.5V6a2 2 0 012-2h3a2 2 0 012 2v1.5"/><path d="M3 12.5h18"/><path d="M12 12.5v2"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    risk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4v6c0 4.5-3.2 7.4-8 8-4.8-.6-8-3.5-8-8V7l8-4z"/><path d="M9.5 12l1.8 1.8L15 10"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1A1.6 1.6 0 008 19.4a1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H2a2 2 0 110-4h.1A1.6 1.6 0 004.6 8a1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V2a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H22a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/></svg>',
    person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 11-3-6.7"/><path d="M21 4v5h-5"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13.5A8.5 8.5 0 019.5 3a8.5 8.5 0 1010.5 10.5z"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2"/><path d="M3 12h18"/></svg>'
  };

  function card(title, sub, body, opts) {
    const o = opts || {};
    return '<section class="card' + (o.cls ? ' ' + o.cls : '') + '">' +
      (title ? '<div class="card-hd"><div class="card-title">' + esc(title) + '</div>' +
        (sub ? '<div class="card-sub">' + esc(sub) + '</div>' : '') +
        (o.right ? '<div class="spacer"></div>' + o.right : '') + '</div>' : '') +
      '<div class="card-bd' + (o.tight ? ' tight' : '') + '">' + body + '</div></section>';
  }

  /* 尾盘强度标签：分时补上来的（engine.tailStats），不参与评分，只做提示 */
  const EM_PHASE_NAME = {
    freeze: '冰点期', thaw: '冰点修复', trial: '试错期', main: '主升期', peak: '高潮期'
  };

  function tailTags(x) {
    const base = (x && x.tags) ? x.tags.slice() : [];
    /* 回封时间：开过板的票才标，10:30 前回封和尾盘才回封不是一个强度 */
    if (x && x.seal && x.seal.breaks > 0) {
      base.push(x.seal.reseals > 0
        ? '回封 ' + YB.engine.hhmm(x.seal.lastReseal)
        : '未回封');
    }
    if (!x || !x.tail) return base;
    const k = x.tail.kind;
    if (k === '平稳') return base;
    const label = k === '近线回落' || k === '压盘' ? '近线回落' : k === '投河' ? '尾盘急跌' : '尾盘走强';
    return base.concat([label]);
  }

  function tagsHtml(arr) {
    if (!arr || !arr.length) return '';
    const seen = new Set();
    const tags = arr.map(t => E.labelInfo(t)).filter(t => !seen.has(t.label) && seen.add(t.label));
    tags.sort((a,b) => ['identity','fact','pattern','risk'].indexOf(a.group)-['identity','fact','pattern','risk'].indexOf(b.group));
    return '<div class="stock-tags">' + tags.map((t) => {
      let cls = 'tag';
      if (t.group === 'risk') cls += ' warn';
      else if (t.group === 'identity' && /龙一|总龙|中军|主线/.test(t.key)) cls += ' hot';
      else if (/孤|跟风|支线/.test(t.key)) cls += ' dim';
      return '<span class="' + cls + '" data-label-group="' + t.group + '" title="' + esc(t.title) + '">' + esc(t.label) + '</span>';
    }).join('') + '</div>';
  }

  /* ==========================================================
   * 市场视图
   * ========================================================== */
  /**
   * 涨跌家数条。
   *
   * A 股口径：跌绿在左、涨红在右，中间那条灰色斜杠是平盘。
   * 宽度按家数等比，但用 flex-grow 而不是百分比——分隔段也占宽度，
   * 百分比相加会超出 100% 把圆角顶掉。
   * 家数上万时不为零宽度做特殊处理：极小的一段自然缩成一条细线，
   * 这比强行给最小宽度更能反映真实的比例。
   *
   * 展开只补「别处没有的」：涨停/跌停紧挨着的情绪卡四格已经写了，
   * 这里再写一遍就是同一屏说两次，所以只留平盘与上涨占比。
   */
  function breadthBar(s, open, em, inner) {
    if (!s) return '';
    const up = Math.max(0, Math.round(s.up || 0));
    const down = Math.max(0, Math.round(s.down || 0));
    const flat = Math.max(0, Math.round(s.flat || 0));
    const total = up + down + flat;
    if (total <= 0) return '';

    const upRatio = up / total * 100;

    return (inner ? '<div class="breadth-inline">' : '<section class="breadth-card">') +
      '<button class="breadth-hd" data-breadth="toggle" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="breadth-n down"><i>跌</i><b>' + down + '</b></span>' +
        '<span class="breadth-spacer"></span>' +
        '<span class="breadth-n up"><i>涨</i><b>' + up + '</b></span>' +
        '<svg class="breadth-chev' + (open ? ' on' : '') + '" viewBox="0 0 24 24" fill="none" ' +
          'stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M9 5l7 7-7 7"/></svg>' +
      '</button>' +
      '<div class="breadth-bar">' +
        (down ? '<i class="bseg down" style="flex-grow:' + down + '"></i>' : '') +
        (flat ? '<i class="bseg flat" style="flex-grow:' + flat + '"></i>' : '') +
        (up ? '<i class="bseg up" style="flex-grow:' + up + '"></i>' : '') +
      '</div>' +
      (open
        ? '<div class="breadth-more">' +
            '<span>平盘 <b>' + flat + '</b></span>' +
            '<span>上涨占比 <b class="up">' + upRatio.toFixed(1) + '%</b></span>' +
          '</div>'
        : '') +
      /* 涨停/跌停/炸板/最高连板：原来单独占情绪卡底部四格（42px），
         并到这里压成一行（22px），首屏少一屏半的滚动 */
      (em
        ? '<div class="breadth-stats">' +
            '<span><b class="up">' + em.inputs.zt + '</b>涨停</span>' +
            '<span><b' + (em.inputs.dt > 5 ? ' class="down"' : '') + '>' +
              em.inputs.dt + '</b>跌停</span>' +
            '<span><b>' + em.inputs.zb + '</b>炸板</span>' +
            '<span><b>' + em.inputs.maxBoard + '板</b>最高</span>' +
          '</div>'
        : '') +
      (inner ? '</div>' : '</section>');
  }

  function renderMarket(st) {
    const m = st.market || {};
    const em = m.emotion;
    const idx = m.indexes || [];

    if (!em) {
      // 首次加载失败：给可重试的明确空态，骨架屏只留给「还在加载」
      if (st.marketLoadError) {
        return '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
          '<div>行情加载失败<br><span style="font-size:11px">网络不可用，或行情接口被限流</span></div>' +
          '<button class="btn btn-primary" data-act="retrymarket" style="margin-top:14px">重新加载</button>' +
          '</div></div></div>';
      }
      /* 盘前/集合竞价：涨停池天然为空，这不是故障，别给"加载失败"也别无限骨架 */
      if (st.preopen) {
        const stTxt = { pre: '盘前', auction: '集合竞价', open: '开盘', lunch: '午间' }[U.marketState()] || '盘前';
        return '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
          '<div>' + stTxt + '，暂无涨停数据<br>' +
          '<span style="font-size:11px">开盘后自动更新，选股池也会同步刷新</span></div>' +
          '<button class="btn btn-primary" data-act="retrymarket" style="margin-top:14px">刷新</button>' +
          '</div></div></div>';
      }
      return '<div class="card"><div class="card-bd"><div class="empty">' +
        ICON.empty + '<div>正在获取市场数据…</div></div></div></div>' +
        skeletonBlock() + skeletonBlock();
    }

    /* 指数：可点击进走势详情（data-kline 用带市场前缀的代码，
       plainCode 会把 sh000001 剥成 6 位数字撞上平安银行） */
    const txOf = {};
    (YB.src.INDEXES || []).forEach(function (x) { txOf[x.code] = x.tx; });
    /* 大盘一张卡：指数 + 涨跌家数 + 涨停四格。
       原来三块各自一张卡（指数行 / 家数条 / 四格），说的是同一件事——
       「今天整体怎么样」，拆开只是多占两段间距。 */
    let html = '<section class="card mkt-card">' +
      '<div class="index-row">' + idx.map((i) => {
        const cls = U.pctClass(i.pct);
        const tx = txOf[i.code] || i.code;
        return '<button class="index-cell" data-kline="' + tx + '" data-name="' + esc(i.name) + '">' +
          '<div class="index-name">' + esc(i.name) + '</div>' +
          '<div class="index-price num ' + cls + '">' + i.price.toFixed(2) + '</div>' +
          '<div class="index-pct num ' + cls + '">' + U.fmtPct(i.pct) + '</div>' +
          '</button>';
      }).join('') + '</div>' +
      '<div class="mkt-body">' + breadthBar(m.snapshot, !!st.breadthOpen, em, true) + '</div>' +
      '</section>';

    /* 行情降级：价格来自东财而不是腾讯，字段完整度不同，得说清 */
    if (em.dataIncomplete) {
      html += '<div class="notice" role="status" style="margin-top:12px">' +
        '<b>市场关键数据缺失</b>：情绪读数仅供参考，暂停新增仓位。' +
        '<button class="btn" data-act="retrymarket">重新加载</button></div>';
    }
    if (m.quoteSrc === 'eastmoney') {
      html += '<div class="notice" style="margin-top:12px">' +
        '<b>腾讯行情异常，已切东财</b>：价格与涨跌幅正常；' +
        '换手、量比、涨停价等少数派生字段可能缺失。</div>';
    }

    /* 备用源模式：说清楚哪块降级了，别让用户以为板块榜消失是 bug */
    if (m.degraded) {
      html += '<div class="notice" style="margin-top:12px">' +
        '<b>东财限流，已切同花顺备用源</b>：涨停名单、连板高度、题材归属、炸板名单正常；' +
        '封单额暂缺，主动性按「封板时间 − 炸板」评（满分 4 而非 6）；' +
        '跌停只有家数没有名单（同花顺无此端点）。</div>';
    }


    /* 情绪主卡：市场页第一问「今天能不能做」，排在量能之前首屏可答
       （量能是解释层，情绪与仓位是结论层，结论先行） */
    const phaseCls = em.phaseKey;
    const markerLeft = Math.max(2, Math.min(98, em.mes));
    html += '<section class="card" style="margin-top:12px">' +
      '<div class="emotion-hero">' +
        '<div class="emotion-top">' +
          '<div class="emotion-score num">' + em.mes + '<small>/100</small></div>' +
          '<div class="emotion-meta">' +
            '<div class="emotion-phase">' + esc(em.phase) + '</div>' +
            '<div class="emotion-cap">建议仓位上限 ' + em.maxPosition + '% · 首仓 ' + em.firstPosition + '%</div>' +
          '</div>' +
        '</div>' +
        '<div class="meter"><div class="meter-marker" style="left:' + markerLeft + '%"></div></div>' +
        '<div class="meter-scale"><span>冰点</span><span>试错</span><span>主升</span><span>高潮</span></div>' +
        (m.volume ? volumeStrip(m.volume, !!st.volumeDeep) : '') +
        ((em.phaseFlipped || (em.phaseLock && em.phaseLock.pending))
          ? '<div class="notice-inline">' + (em.phaseFlipped === 'down'
              ? '<b>风险收紧</b>：' + esc(EM_PHASE_NAME[em.phasePrevious] || '') +
                ' → ' + esc(em.phase) + '，仓位上限已下调'
              : em.phaseFlipped === 'up'
                ? '<b>确认放宽</b>：已按「' + esc(em.phase) + '」重新计算仓位上限'
                : '<b>疑似转强</b>：' + esc(EM_PHASE_NAME[em.phaseLock.pending.key] || '') +
                  ' 待后续交易日确认，期间仍按「' + esc(em.phase) + '」控仓') + '</div>'
          : '') +
        '<div class="advice-box"><b>' + esc(em.advice.title) + '</b> · ' + esc(em.advice.text) +
          (em.retreatRisk >= 2 ? '<br><b style="color:var(--warn)">退潮预警</b>：' +
            esc(em.retreatVotes.join('、')) : '') +
        '</div>' +
        /* 炸板股的尾盘行为：情绪转弱最先出现在这里（11-24 冰山尾盘投河）。
           并进情绪卡做「证据行」，不再单独占一个提示块。 */
        ((m.zbTails || []).length
          ? '<div class="notice-inline">' + m.zbTails.map(function (t) {
              return '<b>' + (t.kind === '近线回落' || t.kind === '压盘' ? '近线回落' : t.kind === '走强' ? '尾盘走强' : '尾盘急跌') + '</b> ' +
                esc(t.name) + ' ' + esc(t.text);
            }).join('　') + '</div>'
          : '') +
      '</div>' +
      '</section>';


    /* 高度天花板 + 昨停溢价（合并成一张结构卡） */
    const hAdv = em.heightAdvice;
    if (hAdv) {
      const contextBlocked = (m.anchorRisk && m.anchorRisk.globalPause) || (m.premiumState && m.premiumState.pause);
      const sup = em.heightCap <= 3;
      const pr = m.premium;
      const pcls = pr ? U.pctClass(pr.avgPct) : '';
      const p1 = pr && pr.promotion && pr.promotion[0];
      html += card('高度天花板',
        pr ? '昨停 ' + U.fmtPct(pr.avgPct) +
          (p1 && p1.total ? ' · 1进2 ' + Math.round(p1.rate * 100) + '%' : '') : null, '' +
        '<div class="height-stats">' +
          '<span>今日最高 <b class="' + (em.todayBoard >= 6 ? 'up' : '') + '">' +
            em.todayBoard + ' 板</b></span>' +
          '<span>近5日峰值 <b>' +
            (em.heightPeak5 == null ? '—' : em.heightPeak5 + ' 板') + '</b></span>' +
          '<span>判定 <b class="' + (sup ? 'down' : 'up') + '">' + esc(em.heightLabel) + '</b></span>' +
        '</div>' +
        '<div class="advice-box" style="margin-top:12px' +
          (sup ? ';border-left-color:var(--warn)' : '') + '">' +
          '<b>' + esc(hAdv.title) + '</b> · ' + esc(contextBlocked
            ? '当前核心风险或赚钱效应未通过，细则暂停新增' : hAdv.text) +
          (em.wideButFlat
            ? '<br><b style="color:var(--warn)">普涨但无高度</b>：资金分散在低位轮动'
            : '') +
        '</div>' +
        (m.anchorRisk ? '<div class="notice-inline' + (m.anchorRisk.level === 'severe' ? ' down' : '') + '"><b>核心风险</b> ' + esc(m.anchorRisk.text) + '</div>' : '') +
        (m.premiumState ? '<div class="notice-inline"><b>赚钱效应</b> ' + esc(m.premiumState.text) +
          (pr && pr.count ? ' · 跌≥5% ' + Math.round(pr.down5 * 100) + '% · ' + pr.count + '/' + (pr.expected || '—') + ' 只' : '') + '</div>' : '') +
        (m.leader ? leaderButton(m.leader, m.emotion) : '') +
        /* 梯队并进同一张卡：高度判定与梯队本来讲的是同一件事（今天能到几板、现在在几板），
           分成两张卡要多一个标题和 12px 间距，首屏白白长一截 */
        ((m.ladder || []).length
          ? '<div class="inline-head">涨停梯队<em>点数字查看该档个股</em></div>' +
            ladderHtml(m.ladder, true)
          : ''),
        { tight: true });
    } else if ((m.ladder || []).length) {
      html += card('涨停梯队', null, ladderHtml(m.ladder, true), { tight: true });
    }

    /* 板块主线（审美·题材地位）：首页只放前 5 行预览，全部进二级页。
       备用源模式下没有行业字段时，若题材归属拿到了（conceptMode）照样能排；
       两个都没有就隐藏，别显示一堆"其他"。 */
    if ((m.sectors || []).length && (!m.degraded || m.conceptMode)) {
      const sec = sectorBoardHtml(m, 4);
      const hasMain = sec.hasMain;
      html += card(m.conceptMode ? '题材涨停榜' : '板块涨停榜',
        (hasMain ? '金色 = 主线题材' : null),
        sec.html,
        { tight: true, right: '<button class="mini-toggle" data-nav="sectors">全部 ' +
          sec.count + ' ›</button>' });
    }

    /* 数据时间旁边带上市场时段：收盘后看到旧数据不会误以为卡死了 */
    const stateText = {
      pre: '盘前', auction: '集合竞价', open: '盘中', lunch: '午间休市', closed: '已收盘'
    }[U.marketState()];
    html += '<div class="footer-note">' +
      (stateText ? stateText + ' · ' : '') +
      (m.updatedAt ? U.fmtTime(m.updatedAt) : '—') +
      (m.stale ? (m.refreshFailed ? ' · 更新失败，显示缓存' : ' · 缓存待更新') : '') + '</div>';
    return html;
  }

  /**
   * 两市量能卡：绝对水位决定「指数能不能走趋势」，
   * 环比方向决定「放量该做机构票还是缩量该做短线核心」。
   */
  /**
   * 两市量能卡。
   *
   * 这张卡回答的是「现在是什么量、这个量意味着什么」，不是「今天比上周多还是少」。
   * 四个层次从外到内：水位（绝对值）→ 中枢（半年台阶）→ 位置（分位）→ 性质（量价配合）。
   * 月度柱状图是复盘价值最高的部分——台阶下移一眼就能看出来。
   */
  /**
   * 两市量能卡（深入版）。
   * 结论层：水位条 + 量价性质徽章（不变）。
   * 事实层（新增）：近20日逐日量 vs 1.5万亿分水岭、涨停/跌停吸金对比、
   *   缩量节奏（连续缩量/地量持续/周环比）、日级量价四象限计数、
   *   近60日站上分水岭天数。
   * 砍掉：原长文 summary 与孤立均量行——信息被结构化读数取代。
   */
  function volumeStrip(v, deep) {
    const FULL = 2.5e12;
    const pct = Math.max(1, Math.min(100, v.turnover / FULL * 100));
    const markPct = 1.5e12 / FULL * 100;
    const ok = v.canSupportIndex;

    const c = v.center || {};
    const nat = v.nature || {};
    const bad = c.key === 'down' || nat.key === 'shrinkDown' || nat.key === 'expandDown';
    const good = c.key === 'up' && nat.key === 'expandUp';
    const stateCls = bad ? ' bad' : good ? ' ok' : '';

    /* 月度台阶（深度读数）：补最近完整月的环比数值 */
    const months = deep ? (v.monthly || []).slice(-7) : [];
    let monthBars = '';
    if (months.length >= 3) {
      const mx = Math.max.apply(null, months.map(function (m) { return m.avg; }));
      const mo = months[months.length - 1];
      const mp = months[months.length - 2];
      const momChg = (mp && mp.avg > 0 && !mo.partial)
        ? (mo.avg / mp.avg - 1) * 100 : null;
      monthBars = '<div class="vm-wrap">' +
        '<div class="vm-title">月均量能（亿手）' +
          '<em>台阶' + (c.key === 'down' ? '下移' : c.key === 'up' ? '上移' : '走平') +
          (momChg != null
            ? ' · 完整月环比 ' + (momChg >= 0 ? '+' : '') + momChg.toFixed(1) + '%'
            : mo.partial ? ' · 当月进行中' : '') + '</em></div>' +
        '<div class="vm-row">' +
        months.map(function (m) {
          const h = Math.max(6, Math.round(m.avg / mx * 54));
          return '<span class="vm-col' + (m.partial ? ' partial' : '') + '">' +
            '<b class="vm-val">' + (m.avg / 1e8).toFixed(1) + '</b>' +
            '<i class="vm-bar" style="height:' + h + 'px"></i>' +
            '<em class="vm-m">' + m.month.slice(5) + '月</em>' +
          '</span>';
        }).join('') +
        '</div></div>';
    }

    /* 专家读数 ①：近20日逐日量（相对刻度，红涨绿跌着色）——深度读数，默认收起 */
    const ex = v.expert;
    let exHtml = '';
    if (deep && ex && ex.days20 && ex.days20.length >= 5) {
      const scaleMax = Math.max.apply(null, ex.days20) * 1.05;
      const closes = ex.days20Close || [];
      const bars = ex.days20.map(function (val, i) {
        const h = Math.max(3, Math.round(val / scaleMax * 100));
        const up = i === 0 ? true : closes[i] > closes[i - 1];
        const cls2 = (i === ex.days20.length - 1 ? ' today' : '');
        return '<i class="' + cls2 + (up ? ' dayup' : ' daydown') +
          '" style="height:' + h + '%"></i>';
      }).join('');
      exHtml += '<div class="d20-wrap">' +
        '<div class="d20-title">近20个交易日成交量' +
          '<em>相对刻度 · 红=价升 绿=价跌 · 亮框 = 今日</em></div>' +
        '<div class="d20">' + bars + '</div></div>';
    }

    /* 专家读数 ②：资金去哪了——涨停/跌停两池的真金白银对比 */
    /* 资金去向放在深度读数里：它是解释层，首屏只留「水位 + 性质」两个结论 */
    const f = deep ? v.funds : null;
    if (f) {
      const ratio = (f.ztAmount > 0 && f.dtAmount > 0) ? f.ztAmount / f.dtAmount : null;
      let verdict = '';
      let vcls = '';
      if (f.ztAmount === 0 && f.dtAmount === 0) {
        verdict = '涨停/跌停池均为空，多空对比暂无样本';
      } else if (f.dtAmount === 0) {
        verdict = '无跌停吸金，空方没有出手';
        vcls = 'up';
      } else if (ratio != null && ratio < 0.8) {
        verdict = '空方吸金是多方 ' + (1 / ratio).toFixed(1) + ' 倍，杀跌资金主导';
        vcls = 'down';
      } else if (ratio != null && ratio > 1.2) {
        verdict = '多方吸金占优，做多资金敢下手';
        vcls = 'up';
      } else if (ratio != null) {
        verdict = '多空吸金接近，资金在观望';
      }
      exHtml += '<div class="kv" style="margin-top:12px">' +
        kv('涨停吸金', U.fmtAmount(f.ztAmount), vcls === 'up' ? 'up' : '') +
        kv('跌停吸金', U.fmtAmount(f.dtAmount), verdict.indexOf('空方') === 0 ? 'down' : '') +
        kv('多空吸金比', ratio == null ? '—' : ratio.toFixed(2),
          ratio == null ? '' : (ratio < 0.8 ? 'down' : ratio > 1.2 ? 'up' : '')) +
      '</div>' +
      (verdict ? '<div class="vol-verdict' + (vcls ? ' ' + vcls : '') + '">' +
        esc(verdict) + '</div>' : '');
    }

    /* 专家读数 ③：节奏 + 日级量价四象限（深度读数） */
    if (deep && ex) {
      const pa = ex.patterns || {};
      exHtml += '<div class="kv" style="margin-top:12px">' +
        kv('连续缩量', v.downDays > 0 ? v.downDays + ' 日' : '—',
          v.downDays >= 3 ? 'warnc' : '') +
        kv('地量持续', ex.dryStreak > 0 ? ex.dryStreak + ' 日' : '—',
          ex.dryStreak >= 3 ? 'warnc' : '') +
        kv('周环比', (v.trend5 != null && isFinite(v.trend5)
          ? (v.trend5 >= 0 ? '+' : '') + ((v.trend5 - 1) * 100).toFixed(1) + '%' : '—'),
          v.trend5 != null && v.trend5 < 0.92 ? 'warnc' : '') +
      '</div>' +
      '<div class="kv" style="margin-top:8px">' +
        kv('价升量缩', pa.upShrink + ' 日') +
        kv('价跌量缩', pa.downShrink + ' 日', pa.downShrink >= 8 ? 'warnc' : '') +
        kv('价跌量增', pa.downExpand + ' 日', pa.downExpand >= 2 ? 'down' : '') +
      '</div>';
    }

    /* 语境行（替代原长文 summary） */
    const bits = [];
    if (v.position && v.position.p120 != null) {
      bits.push('近120日分位 <b>' + Math.round(v.position.p120 * 100) + '%</b>');
    }
    if (v.ma && v.ma.d60 > 0) {
      bits.push('60日均量 <b>' + (v.ma.d60 / 1e8).toFixed(1) + '</b> 亿手');
    }
    if (c.slope != null) {
      bits.push('中枢斜率 <b>' + (c.slope >= 0 ? '+' : '') + (c.slope * 100).toFixed(1) + '%</b>');
    }
    if (ex && ex.center20v40 != null) {
      bits.push('近20日均量较前段 <b>' + (ex.center20v40 >= 0 ? '+' : '') +
        (ex.center20v40 * 100).toFixed(1) + '%</b>');
    }
    if (v.gapToSupport > 0) {
      bits.push('距1.5万亿差 <b>' + Math.round(v.gapToSupport) + '</b> 亿');
    }
    const bitsRow = (deep && bits.length)
      ? '<div class="vol-bits">' + bits.join('　·　') + '</div>' : '';

    /* 量能并进情绪卡，只留一行：
       「两市量能 0.34万亿 地量 ├──┤ 指数不支撑 [深度]」
       原来是一整张卡（标题 + 水位 + 刻度 + 解释层），而它回答的问题
       「钱够不够」和情绪回答的「能不能做」本来就该一起看。 */
    const subTxt = [c.label || '', nat.label && nat.label !== '量价未知' ? nat.label : '']
      .filter(Boolean).join(' · ');
    /* 一行放不下五样东西（360px 上「深度」会被挤出卡片）：
       主行只留 标签 + 数字 + 量级 + 进度 + 按钮，「指数支撑」并到第二行。 */
    const supTxt = '指数' + (v.support || '');
    const subLine = [supTxt, subTxt].filter(Boolean).join(' · ');
    return '<div class="vol-strip">' +
        '<span class="vol-strip-l">两市量能</span>' +
        '<b class="vol-strip-n num">' + (v.yi / 1e4).toFixed(2) + '<small>万亿</small></b>' +
        '<span class="vol-lv' + stateCls + '">' + esc(v.mainLabel) + '</span>' +
        '<span class="vol-mini"><i class="vol-fill' + stateCls + '" style="width:' + pct + '%"></i>' +
          '<span class="vol-mark" style="left:' + markPct + '%"></span></span>' +
        '<button class="mini-toggle' + (deep ? ' on' : '') + '" data-voldeep>' +
          (deep ? '收起' : '深度') + '</button>' +
      '</div>' +
      (subLine ? '<div class="vol-sub' + (ok ? '' : ' bad') + '">' + esc(subLine) + '</div>' : '') +
      (deep
        ? '<div class="vol-deep">' + exHtml + bitsRow + monthBars +
          (v.play ? '<div class="vol-play">' + esc(v.play) + '</div>' : '') + '</div>'
        : '');
  }

  function stat(v, k, cls) {
    return '<div class="stat"><div class="stat-v num ' + (cls || '') + '">' + v + '</div>' +
      '<div class="stat-k">' + esc(k) + '</div></div>';
  }

  /** 市场页的梯队条：只保留档位格子，点档位进二级页（renderLadderPage） */
  function ladderHtml(ladder, noTip) {
    let html = '<div class="ladder">' + ladder.map((l) => {
      const hot = l.boards >= 3 ? ' hot' : '';
      return '<button class="ladder-cell' + hot + '" data-ladder="' + l.boards + '">' +
        '<b>' + l.count + '</b><span>' + (l.boards >= 20 ? '最高' : l.boards + '板') + '</span>' +
        '</button>';
    }).join('') + '</div>' +
      (noTip ? '' : '<div class="ladder-tip">点数字查看该档个股</div>');
    return html;
  }

  /** 总龙的类型：连板龙 / 涨停龙 / 人气龙（未涨停） */
  function leaderKind(l) {
    if ((l.boards || 0) >= 2) return '连板龙';
    if ((l.boards || 0) === 1) return '涨停龙';
    return '人气龙';
  }

  /**
   * 总龙卡：先给是谁，再给"凭什么"。
   * 趋势那一行直接回答「涨了多久、涨了多少」——总龙不是今天最热闹的那只，
   * 是一路涨上来、今天还没破的那只。
   * 有伴生龙时补一行：同一轮周期里跟着走的第二只（九阳 / 冰山 这种双头结构）。
   */
  function leaderButton(l, em) {
    const t = l.trend;
    const trendLine = (t && isFinite(t.gain) && isFinite(t.days))
      ? '涨 ' + t.days + ' 日 · 累计 ' + (t.gain >= 0 ? '+' : '') +
        (t.gain * 100).toFixed(0) + '%' + (t.newHigh ? ' · 创新高' : '')
      : '';
    const comp = l.companion;
    /* 只有同时满足「同期启动 + 上限受压制 + 同一条线」才叫伴生龙；
       不满足的降级为次龙并写明差在哪，避免把补涨/卡位当成伴生去持有。 */
    const ck = (comp && comp.kind) || '伴生龙';   // 旧快照里的 companion 没 kind，按伴生兜底
    const compLine = (comp && comp.name)
      ? ck + ' · ' + comp.name + ' ' + comp.score +
        (comp.follow ? '（跟随 ' + comp.follow + ' 次）' :
          comp.pace ? '（规模 ' + Math.round(comp.pace * 100) + '%）' : '') +
        (comp.others ? ' · 同共振 ' + comp.others + ' 只' : '') +
        (comp.why ? ' · ' + String(comp.why).split('（')[0].slice(0, 30) : '')
      : '';
    const siege = l.siege;
    const siegeLine = (siege && siege.name)
      ? '卡位候选 · ' + siege.name + ' ' + siege.boards + ' 板（当前高度差 ' + siege.gap + ' 板）'
      : '';
    const evidenceLine = E.companionEvidence(l.companionEvidence, E.cstDateStr());
    /* 卫冕说明：今天不是最高分却仍是总龙，要让人知道为什么（避免"是不是算错了"） */
    const holdLine = (l.lockHeld && l.heldAgainst)
      ? '卫冕 · ' + (l.holdWhy || '') + ' · 最高分 ' + l.heldAgainst.name + ' ' + l.heldAgainst.score : '';
    const takeLine = l.tookOver
      ? '换人 · ' + l.tookOver.from + '（' + String(l.tookOver.why || '趋势已破').split('（')[0] + '）' : '';
    const weakLine = l.weakBasis
      ? '趋势数据不可用，当前按当日人气排序——这不是总龙的正常判定' : '';
    const preLine = l.preopenFix
      ? '盘前按趋势预判；开盘后按实时行情复核' : '';
    return '<button class="h-leader" data-kline="' + esc(l.code) +
      '" data-name="' + esc(l.name) + '">' +
      '<span class="h-leader-l">总龙</span>' +
      '<span class="h-leader-main">' +
        '<span class="h-leader-n">' + esc(l.name) +
          '<em>' + leaderKind(l) +
          ((l.boards || 0) > 0 ? ' · ' + l.boards + ' 板' : ' · 今日未涨停') +
          ' · 总龙度 ' + l.leaderScore + '</em></span>' +
        (trendLine ? '<span class="h-leader-trend">' + esc(trendLine) + '</span>' : '') +
        (compLine ? '<span class="h-leader-trend h-leader-comp">' + esc(compLine) + '</span>' : '') +
        (siegeLine ? '<span class="h-leader-trend h-leader-comp">' + esc(siegeLine) + '</span>' : '') +
        (evidenceLine ? '<span class="h-leader-trend h-leader-comp">' + esc(evidenceLine) + '</span>' : '') +
        (holdLine ? '<span class="h-leader-trend h-leader-comp">' + esc(holdLine) + '</span>' : '') +
        (takeLine ? '<span class="h-leader-trend h-leader-comp">' + esc(takeLine) + '</span>' : '') +
        (weakLine ? '<span class="h-leader-trend h-leader-comp">' + esc(weakLine) + '</span>' : '') +
        (preLine ? '<span class="h-leader-trend h-leader-comp">' + esc(preLine) + '</span>' : '') +
        (l.tail && l.tail.kind !== '平稳'
          ? '<span class="h-leader-trend h-leader-comp">' + esc(l.tail.text) + '</span>' : '') +
      '</span>' +
      '<span class="h-leader-go">看K线 ›</span>' +
      '</button>';
  }

  function ladderRow(x) {
    const cls = U.pctClass(x.pct);
    return '<button class="lstock" data-kline="' + esc(x.code) + '" data-name="' + esc(x.name) + '">' +
      '<span class="lstock-l">' +
        '<span class="lstock-name">' + esc(x.name) + '</span>' +
        '<span class="lstock-meta">' + esc(x.code) +
          (x.industry ? ' · ' + esc(x.industry) : '') + '</span>' +
      '</span>' +
      '<span class="lstock-r">' +
        '<span class="lstock-price num ' + cls + '">' + x.price.toFixed(2) + '</span>' +
        '<span class="lstock-seal num">封 ' + U.fmtAmount(x.sealAmount) + '</span>' +
      '</span>' +
      '</button>';
  }

  function skeletonBlock() {
    return '<div class="card"><div class="card-bd">' +
      '<div class="skeleton" style="height:15px;width:40%;margin-bottom:12px"></div>' +
      '<div class="skeleton" style="height:11px;width:100%;margin-bottom:8px"></div>' +
      '<div class="skeleton" style="height:11px;width:82%;margin-bottom:8px"></div>' +
      '<div class="skeleton" style="height:11px;width:64%"></div>' +
      '</div></div>';
  }

  /* ==========================================================
   * 选股视图
   * ========================================================== */
  /* ---- 短线池分区谓词（模块级）----
     审美·自选池精简：只看主线里的龙一/中军/总龙（coreOf），其余全是干扰。
     2026-11-28:「只看核心」同时排除黑名单(黑名单中军曾混进核心视图)。
     不建议参与(veto/黑名单/高度压制非龙头)的股票不进评分排行，单独分区
     展示（R-L3A-21）。两个谓词必须模块级共享——榜外区「展开其余」
     重建行时用同一套判定，窗口内外口径才不会分叉。 */
  function coreOf(x) {
    return !x.veto && (x.tags || []).indexOf('黑名单') < 0 &&
      (x.isLeader || /龙一|并列龙一|中军/.test((x.tags || []).join('|')));
  }
  function isExcludedRow(x) {
    return !!x.veto || (x.tags || []).indexOf('黑名单') >= 0 || !!x.focusOnly;
  }

  /** 榜外区「展开其余 N 只」：从第 from 行开始重建（增量插入，不整页重绘） */
  function excludedRestHtml(st, from, count) {
    const p = st.short;
    const list = (p && p.list) || [];
    const shown = st.shortCore ? list.filter(coreOf) : list;
    const excluded = shown.filter(isExcludedRow);
    return excluded.slice(from,count?from+count:undefined).map((x) => stockRow(x, st, false, null)).join('');
  }

  function renderPicks(st) {
    const tab = st.pickTab || 'short';
    let html = '<div class="segment">' +
      '<button data-picktab="short" class="' + (tab === 'short' ? 'on' : '') + '">短线情绪池</button>' +
      '<button data-picktab="swing" class="' + (tab === 'swing' ? 'on' : '') + '">波段资金池</button>' +
      '</div>';

    if (tab === 'short') html += renderShort(st);
    else html += renderSwing(st);
    return html;
  }

  /** 审美·仓位口径：分歧行情切核心，弱势行情切抱团 */
  function coreStrategyHint(em) {
    if (!em) return '';
    const zt = em.inputs ? em.inputs.zt : 0;
    const zb = em.inputs ? em.inputs.zb : 0;
    if (em.phaseKey === 'freeze' || em.phaseKey === 'thaw') {
      return '弱势阶段控制新增，核心也不例外';
    }
    if (zt + zb > 0 && zb / (zt + zb) >= 0.3) {
      return '只切主线核心，等分歧转一致';
    }
    if (em.heightSuppressed) {
      return '缩小观察范围，持仓按止损处理';
    }
    return '';
  }

  function renderShort(st) {
    const p = st.short;
    if (!p) return skeletonBlock() + skeletonBlock();
    const list = p.list || [];
    if (!list.length) {
      return '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
        '<div>今日暂无涨停数据<br><span style="font-size:11px">非交易日或盘前，涨停池为空</span></div>' +
        '</div></div></div>';
    }

    const em = st.market && st.market.emotion;
    const leader = st.market && st.market.leader;
    /* 排序口径放在标题栏的副标题里，不再用一整段说明占据首屏。 */
    let html = '';

    if (em && em.heightSuppressed) {
      html += '<div class="focus-warn">' +
        '<b>高度压在 ' + em.heightCap + ' 板</b>' +
        '<span>' + esc(em.heightAdvice.text) + '</span>' +
        (leader ? '<span class="focus-leader">当前总龙：' + esc(leader.name) +
          '（' + leaderKind(leader) + ' · 总龙度 ' + leader.leaderScore +
          (leader.inPool === false ? ' · 今日未涨停' : '') + '）</span>' : '') +
        '</div>';
    }

    if (em && em.maxPosition <= 10) {
      html += '<div class="notice" style="margin-bottom:12px">当前情绪阶段（' + esc(em.phase) +
        '）仓位上限仅 ' + em.maxPosition + '%，下列标的仅供观察，不建议开新仓。</div>';
    }

    /* 审美·自选池精简：只看主线里的龙一/中军/总龙，其余全是干扰。
       2026-11-28:「只看核心」同时排除黑名单(黑名单中军曾混进核心视图)。
       谓词在模块级（coreOf/isExcludedRow）：榜外区「展开其余」重建行时
       必须用同一套判定，否则窗口内外口径不一致 */
    const coreOnly = !!st.shortCore;
    const coreList = list.filter(coreOf);
    const shown = coreOnly ? coreList : list;
    const ranked = shown.filter((x) => !isExcludedRow(x));
    const excluded = shown.filter(isExcludedRow);
    const top = ranked.slice(0, 40);
    // 每轮只合成一次持仓快照，避免每个候选重复读盘与费用计算。
    const pf = YB.pf.snapshot(st.pfQuotes || {}, U.store.get('capital', 100000),
      U.store.get('stopPct', 6), em);

    html += '<section class="card"><div class="card-hd"><div class="card-title">涨停池评分</div>' +
      '<div class="card-sub">' + (coreOnly
        ? '核心 ' + coreList.length + ' 只'
        : '按接力分 · ' + ranked.length + ' 只 · 榜外 ' + excluded.length) + '</div>' +
      '<div class="spacer"></div>' +
      '<button class="mini-toggle' + (coreOnly ? ' on' : '') + '" data-corefilter="core">' +
      (coreOnly ? '看全部' : '只看核心') + '</button>' +
      '</div>' +
      '<div style="padding:0">' +
      (top.length
        ? top.map((x) => stockRow(x, st, true, pf)).join('')
        : '<div class="empty" style="padding:20px">没有符合「核心审美」的标的<br>' +
          '<span style="font-size:11px">宁缺毋滥：没有龙一和中军就空仓等</span></div>') +
      '</div></section>';

    /* 榜外区:不建议参与的股票不进排行,但仍可展开看原因(信息只分层不删除)。
       2026-11-28(界面卡顿修复):大池日(如 417 家涨停)榜外可达 300+ 行——
       旧逻辑全量渲染,选股页 HTML 462KB/1.4 万 DOM 节点,innerHTML 解析+
       布局一次 ~200ms,手机上翻倍,这就是「切 tab 卡顿」的主体。
       评分区本就有 40 只截断,榜外同样窗口化:先出 20 行,其余点一次
       按钮增量插入(document 级事件委托,插入的行天然可用),不整页重绘。 */
    if (excluded.length) {
      const EXC_WINDOW = 20;
      /* 展开数量要进状态：只记在 DOM 上，任何一次刷新/切 tab 都会塌回 20 行。 */
      const limit = Math.max(EXC_WINDOW, Number(st.excludedLimit) || EXC_WINDOW);
      const rest = excluded.slice(limit);
      html += '<section class="card" style="margin-top:12px"><div class="card-hd">' +
        '<div class="card-title">不建议参与 · 不计排行</div>' +
        '<div class="card-sub">' + excluded.length + ' 只 · 硬否决 / 黑名单 / 高度压制非龙头</div>' +
        '</div><div style="padding:0" id="excludedRows">' +
        excluded.slice(0, limit).map((x) => stockRow(x, st, false)).join('') +
        (rest.length
          ? '<button class="more-btn" data-more="excluded" data-offset="' + limit + '">展开其余 ' +
            rest.length + ' 只 · 需要时再加载</button>'
          : '') +
        '</div></section>';
    }

    const hint = coreStrategyHint(em);
    if (hint) html += '<div class="notice" style="margin-top:12px">当前口径：' + esc(hint) + '</div>';
    return html;
  }

  function stockRow(x, st, inRank, pf) {
    const cls = U.pctClass(x.pct);
    const g = 'g' + (x.grade || 'D');
    const sectors = E.sectorNames(x);
    const execution = E.executionState(Object.assign({}, x, x.executionQuote || {}), {
      stale: !st.market || !!st.market.stale, preopen: !!st.preopen, proof: x.executionProof,
      stopPct: U.store.get('stopPct', 6)
    });
    const execHint = execution.state === 'locked' && /一字/.test(execution.text)
      ? '一字，等开板'
      : execution.state === 'opened-unconfirmed' && /^开板/.test(execution.text)
        ? '开板，承接待确认' : '';
    const flags = (x.flags || []).map((f) => {
      const veto = /ST|北交所|杂毛|巨换手|反复炸板/.test(f);
      return '<div class="flag' + (veto ? ' veto' : '') + '">' + esc(f) + '</div>';
    }).join('');

    return '<div class="stock' + (x.isLeader ? ' is-leader' : '') +
      (x.focusOnly ? ' is-focus' : '') + '" data-stock="' + esc(x.code) + '" data-kind="short">' +
      '<div class="stock-main">' +
        '<div class="score-badge ' + g + '">' + x.score + '</div>' +
        '<div class="stock-id">' +
          '<div class="stock-name">' + esc(x.name) +
            '<span class="stock-code">' + esc(x.code) + '</span></div>' +
          tagsHtml(tailTags(x)) +
          (sectors.length>1?'<div class="execution-hint">'+esc(x.industry)+' · 关联 '+sectors.length+' 板块</div>':'') +
          (execHint ? '<div class="execution-hint">' + esc(execHint) + '</div>' : '') +
        '</div>' +
        '<div class="stock-right">' +
          '<div class="stock-price num ' + cls + '">' + x.price.toFixed(2) + '</div>' +
          '<div class="stock-pct num ' + cls + '">' + U.fmtPct(x.pct) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="stock-detail">' +
        '<div class="kv">' +
          '<div class="kv-cell"><div class="k">连板</div><div class="v">' + x.boards + ' 板</div></div>' +
          '<div class="kv-cell"><div class="k">封单/流通</div><div class="v">' +
            (x.sealRatio * 100).toFixed(1) + '%</div></div>' +
          '<div class="kv-cell"><div class="k">封单额</div><div class="v">' +
            U.fmtAmount(x.sealAmount) + '</div></div>' +
          '<div class="kv-cell"><div class="k">换手</div><div class="v">' + x.turnover.toFixed(1) + '%</div></div>' +
          '<div class="kv-cell"><div class="k">流通市值</div><div class="v">' +
            (x.floatCap / 1e8).toFixed(0) + '亿</div></div>' +
          '<div class="kv-cell"><div class="k">题材地位</div><div class="v">' +
            (x.sector ? esc(x.sector) + ' #' + x.rank : '—') + '</div></div>' +
          (x.tail
            ? '<div class="kv-cell"><div class="k">尾盘</div><div class="v">' +
              (x.tail.tail >= 0 ? '+' : '') + x.tail.tail.toFixed(1) + '%' +
              (x.tail.kind === '平稳' ? '' : '（' + esc(x.tail.kind) + '）') + '</div></div>'
            : '') +
          (x.seal && x.seal.breaks > 0
            ? '<div class="kv-cell"><div class="k">回封</div><div class="v">' +
              (x.seal.reseals > 0
                ? YB.engine.hhmm(x.seal.lastReseal) + '（' + x.seal.breaks + ' 次开板）'
                : '未回封（开板 ' + x.seal.breaks + ' 次）') + '</div></div>'
            : '') +
        '</div>' +
        membershipHtml(x) + alertHtml(x.alertRoom) +
        (flags ? '<div class="flag-list">' + flags + '</div>' : '') +
        '<div class="signal' + (inRank === false ? '" style="color:var(--text-3)' : ' buy') + '"><span class="s-name">' +
          (inRank === false ? '排行状态' : '模拟预算') + '</span><span>' +
          (inRank === false ? '不计排行 · 不建议参与（原因见上方旗标）' : planText(st, x, pf)) +
          '</span></div>' +
        '<div class="pos-actions">' +
          '<button class="btn" data-kline="' + esc(x.code) + '" data-name="' + esc(x.name) + '">看K线</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function planText(st, x, exposure) {
    const em = st.market && st.market.emotion;
    const m = st.market || {}, l = m.leader;
    const related = ((m.anchorRisk && m.anchorRisk.anchors) || []).map(function (a) { return a.code; });
    if (l && l.companion) related.push(l.companion.code);
    const gate = E.entryDecision(x, em, {
      stale: !st.market || !!m.stale, preopen: !!st.preopen,
      anchorRisk: m.anchorRisk, premiumState: m.premiumState, relatedCodes: related,
      nested: st.conceptNested, quote: x.executionQuote, stopPct: U.store.get('stopPct', 6)
    });
    if (gate.verdict !== 'buy') return esc(gate.text + '：' + gate.reason);
    const pf = exposure || YB.pf.snapshot(st.pfQuotes || {}, U.store.get('capital', 100000),
      U.store.get('stopPct', 6), em);
    const held = pf.rows.find((r) => r.code === x.code);
    const p = E.plan({
      capital: U.store.get('capital', 100000),
      phaseKey: em.phaseKey,
      emotion: em,
      currentWeight: pf.totalWeight,
      stockWeight: held ? held.weight : 0,
      currentPlannedRisk: pf.plannedRisk,
      exposureIncomplete: pf.quoted < pf.count,
      score: x.score,
      veto: x.veto,
      stopPct: U.store.get('stopPct', 6)
    });
    if (p.suggested === 0) return esc(p.note);
    return '模拟首仓 ' + p.firstEntry + '%（约 ' + p.firstAmount.toLocaleString('zh-CN') + ' 元），' +
      '本次新增上限 ' + p.suggested + '% · 止损 -' + p.stopPct + '%';
  }

  function renderSwing(st) {
    if (st.swingScanning) {
      return '<div class="card"><div class="card-bd">' +
        '<div style="font-size:13px;color:var(--text);margin-bottom:8px">正在扫描波段候选…</div>' +
        '<div class="progress-line"><i id="swingProg" style="width:' +
        (st.swingProgress || 4) + '%"></i></div>' +
        '<div style="font-size:11px;color:var(--text-3);margin-top:8px">逐只拉取日线并聚合月线/周线，' +
        '首次约 10-25 秒；结果当日缓存，次日自动更新</div></div></div>';
    }
    const s = st.swing;
    if (!s || !s.items) {
      return '<div class="card"><div class="card-bd"><div class="empty" style="padding:22px 10px 18px">' +
        '<div style="font-size:13px;color:var(--text);margin-bottom:6px">没有符合条件的波段候选</div>' +
        '<button class="btn btn-primary btn-block" id="btnSwingScan">' + ICON.scan + ' 重新扫描</button>' +
        '</div></div></div>';
    }

    let html = '<div class="notice" style="margin-top:12px"><b>形态观察清单</b>：' +
      '回踩、横盘和突破只描述量价条件，不代表买点成立。历史表现随年份、市场环境和交易成本变化，' +
      '尚未确认稳定的成本后优势；执行条件与仓位需另行确认。</div>';

    const items = s.items;
    const readyCnt = items.filter((i) => i.pbBuyReady).length;
    html += '<div class="segment" style="margin-bottom:12px">' +
      '<button data-swfilter="ready" class="' + ((s.filter || 'ready') === 'ready' ? 'on' : '') + '">形态触发 ' +
        readyCnt + '</button>' +
      '<button data-swfilter="all" class="' + (s.filter === 'all' ? 'on' : '') + '">全部 ' + items.length + '</button>' +
      '</div>';

    const shown = s.filter === 'all' ? items : items.filter((i) => i.pbBuyReady);
    if (!shown.length) {
      html += '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
        '<div>本次扫描没有触发候选形态<br>可查看全部观察结果</div>' +
        '<div style="margin-top:8px"><button class="btn" data-swfilter="all" style="font-size:12px">' +
        '查看全部 ' + items.length + ' 只扫描结果</button></div></div></div></div>';
    } else {
      const limit=st.swingLimit||40;
      html += '<section class="card">' + shown.slice(0,limit).map((i) => swingRow(i)).join('') + '</section>'+
        (shown.length>limit?'<button class="btn btn-block" data-list-more="swingLimit">继续显示 '+Math.min(40,shown.length-limit)+' 只</button>':'');
    }

    html += '<div class="notice" style="margin-top:12px">扫描范围：成交额榜前 100 只中，' +
      '流通市值 20-800 亿、60 日涨幅未过 60% 的候选（本次 ' + (s.scanned || items.length) + ' 只）。' +
      '标签按日线形态触发，排序分数沿用旧观察评分，不表示收益概率。</div>';

    html += '<button class="btn btn-block" id="btnSwingScan" style="margin-top:12px">' + ICON.scan +
      ' 重新扫描</button>';
    return html;
  }

  function swingRow(i) {
    const g = 'g' + (i.grade || 'D');
    const tags = (i.pbTags || []).slice();
    if (i.heapMonths >= 4) tags.push('月线堆量' + i.heapMonths + '月');
    if (i.weekUp) tags.push('周线向上');
    if (i.conditions.shrink) tags.push('极致缩量');
    if (i.conditions.hasLimitUp) tags.push('前有涨停');
    if (i.pbBuyReady) tags.push('形态触发');
    else if (i.buyReady) tags.push('旧口径观察');

    return '<div class="stock" data-stock="' + esc(i.code) + '" data-kind="swing">' +
      '<div class="stock-main">' +
        '<div class="score-badge ' + g + '">' + i.score + '</div>' +
        '<div class="stock-id">' +
          '<div class="stock-name">' + esc(i.name) + '<span class="stock-code">' + esc(i.code) + '</span></div>' +
          tagsHtml(tags) +
        '</div>' +
        '<div class="stock-right">' +
          '<div class="stock-price num ' + U.pctClass(i.pct) + '">' + i.price.toFixed(2) + '</div>' +
          '<div class="stock-pct num ' + U.pctClass(i.pct) + '">' + U.fmtPct(i.pct) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="stock-detail">' +
        '<div class="kv">' +
          '<div class="kv-cell"><div class="k">放量月数</div><div class="v">' + i.heapMonths + ' 个月</div></div>' +
          '<div class="kv-cell"><div class="k">6月涨幅</div><div class="v">' + U.fmtPct(i.gather, 0) + '</div></div>' +
          '<div class="kv-cell"><div class="k">今日量/5日</div><div class="v">' +
            (i.volShrink * 100).toFixed(0) + '%</div></div>' +
          '<div class="kv-cell"><div class="k">距250日高</div><div class="v">' +
            (i.pos250 * 100).toFixed(0) + '%</div></div>' +
          '<div class="kv-cell"><div class="k">20日线</div><div class="v">' + i.ma20.toFixed(2) + '</div></div>' +
          '<div class="kv-cell"><div class="k">流通市值</div><div class="v">' +
            ((i.floatCap || 0) / 1e8).toFixed(0) + '亿</div></div>' +
        '</div>' +
        (i.pbBuyReady
          ? '<div class="signal"><span class="s-name">形态触发</span><span>' +
            (i.pbTags || []).map(t => esc(E.labelInfo(t).label)).join('、') + '<span class="s-note">' +
            '仅列观察条件；成交、止损和可用仓位需另行确认</span></span></div>'
          : i.buyReady
            ? '<div class="signal"><span class="s-name" style="color:var(--text-2)">旧口径买点(研究观察)</span><span>' +
              '旧日线组合满足条件；未使用月线堆量作为买点前提，仅作研究观察</span></div>'
            : '<div class="signal"><span class="s-name" style="color:var(--text-2)">观察</span><span>' +
              '候选形态未触发，继续观察</span></div>') +
        '<div class="pos-actions">' +
          '<button class="btn" data-kline="' + esc(i.code) + '" data-name="' + esc(i.name) + '">看K线</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ==========================================================
   * 风控视图
   * ========================================================== */
  function renderRisk(st) {
    const em = st.market && st.market.emotion;
    let pageTop = pageHead('风控与纪律', '仓位刻度 · 执行清单 · 黑名单已接入选股');
    const capital = U.store.get('capital', 100000);
    const stopPct = U.store.get('stopPct', 6);
    const pf = YB.pf.snapshot(st.pfQuotes || {}, capital, stopPct, em);
    const gate = E.entryDecision({ score: 70 }, em, {
      marketOnly: true,
      anchorRisk: st.market && st.market.anchorRisk, premiumState: st.market && st.market.premiumState,
      stale: !st.market || !!st.market.stale, preopen: !!st.preopen,
      exposureIncomplete: pf.quoted < pf.count
    });
    const plan = em ? E.plan({
      capital, phaseKey: em.phaseKey, stopPct,
      emotion: em, currentWeight: pf.totalWeight, currentPlannedRisk: pf.plannedRisk,
      exposureIncomplete: pf.quoted < pf.count,
      veto: gate.verdict !== 'buy',
      blockedReason: gate.verdict !== 'buy' ? gate.reason : '',
      riskBudgetPct: 2, score: 70   // 单笔风险预算：无设置入口，固定 2%
    }) : null;

    let html = pageTop;

    /* 仓位计算器 */
    const rows = E.POSITION_TABLE;
    html += card('仓位刻度', null, '' +
      '<div class="kv" style="grid-template-columns:repeat(3,1fr)">' +
        '<div class="kv-cell"><div class="k">总资金</div><div class="v">' +
          (capital / 10000).toFixed(1) + ' 万</div></div>' +
        '<div class="kv-cell"><div class="k">单笔止损</div><div class="v">-' + stopPct + '%</div></div>' +
        '<div class="kv-cell"><div class="k">单笔风险预算</div><div class="v">' +
          '2%</div></div>' +
      '</div>' +
      (plan ? '<div class="advice-box" style="margin-top:12px">' +
        '<b>' + esc(em.phase) + '</b> · ' + plan.note +
        '<br>单笔风险预算 ' + plan.singleRisk.toLocaleString('zh-CN') + ' 元；跳空或跌停可能超出计划' +
        '</div>' : '') +
      '<div style="display:flex;gap:8px;margin-top:12px">' +
        '<button class="btn" style="flex:1" id="btnCapital">改资金</button>' +
        '<button class="btn" style="flex:1" id="btnStop">改止损</button>' +
      '</div>');

    html += card('当前录入持仓的风险估算', '按已录入持仓与可用报价', '<div class="kv">' +
      kv('计划止损损失', money(pf.plannedRisk)) + kv('模拟风险余额', money(Math.max(0, capital * .03 - pf.plannedRisk))) +
      kv('同向单次跌停压力', money(pf.stressOneLimit)) + kv('连续三次跌停压力', money(pf.stressThreeLimits)) +
      '</div><div class="notice">3% 是模拟新增预算，不是实盘亏损上限。' +
      (pf.quoted < pf.count ? '持仓报价未齐，估算待确认。' : '跳空与费用可能放大损失。') + '</div>');

    /* 阶段表 */
    const PHASE_ROWS = [
      { key: 'freeze', name: '冰点期',   hint: '空仓' },
      { key: 'thaw',   name: '冰点修复', hint: '10% 试错' },
      { key: 'trial',  name: '试错期',   hint: '小仓试错' },
      { key: 'main',   name: '主升期',   hint: '回封加仓' },
      { key: 'peak',   name: '高潮期',   hint: '只减不加' }
    ];
    html += card('各阶段仓位上限', null, '' +
      '<div class="bar-list">' + PHASE_ROWS.map((r) => {
        const cap = rows[r.key].max;
        const w = cap === 0 ? 2 : cap;
        const active = em && em.phaseKey === r.key;
        return '<div class="bar-item">' +
          '<span class="bar-name"' + (active ? ' style="font-weight:700;color:var(--accent)"' : '') + '>' +
            r.name + (active ? ' ●' : '') + '</span>' +
          '<span class="bar-track"><span class="bar-fill" style="width:' + w + '%;' +
            'background:linear-gradient(90deg,var(--accent),color-mix(in srgb,var(--accent) 30%,transparent))"></span>' +
            '<span class="bar-cnt">' + cap + '%</span></span>' +
          '<span class="bar-leader">' + esc(r.hint) + '</span>' +
        '</div>';
      }).join('') + '</div>', { tight: true });

    /* 交易纪律 */
    const checks = U.store.get('checks', {});
    const checklist = [
      'c1|开仓前已定好止盈止损价',
      'c2|首仓按当前有效额度执行，不一次打满',
      'c3|优先观察主线核心，逐股确认风险与可成交条件',
      'c4|核对竞价与后续承接；经验比例不作为已验证买点',
      'c5|9:20 前只看不动（可撤单，诱多诱空）',
      'c6|下跌途中绝不补仓、不做 T 摊成本',
      'c7|大赚之后、大亏之后都空仓一天',
      'c8|触及预设止损及时执行；跳空与跌停可能无法按计划价格成交'
    ];
    html += card('每日执行清单', null, checklist.map((line) => {
      const [id, text] = line.split('|');
      const done = checks[id];
      return '<div class="check-item' + (done ? ' done' : '') + '" data-check="' + id + '">' +
        '<span class="check-box">' + ICON.check + '</span>' +
        '<span class="check-text">' + esc(text) + '</span></div>';
    }).join(''), { tight: true });

    /* 黑名单：前七条已接入选股自动标注，后两条属持仓纪律。
       豁免口径要写清楚，否则用户看到「总龙」挂着黑名单会以为是 bug */
    html += card('黑名单', '标黄条目 = 选股页自动标注（按跟风票判定，龙一/总龙豁免）',
      E.BLACKLIST.map((b) =>
      '<div class="switch-row"><div class="switch-label">' + esc(b.k) +
      '<div class="switch-desc">' + esc(b.v) + '</div></div>' +
      '<span class="tag' + (b.auto === '选股自动标注' ? ' hot' : '') + '">' +
        esc(b.auto || '') + '</span></div>'
    ).join(''), { tight: true });

    html += '<div class="notice">计划止损不是最大亏损保证。账户、同题材集中度与无法成交风险需同时管理。</div>';
    return html;
  }

  /** 金额：1.23万 / 4,567 */
  function money(v, sign) {
    const a = Math.abs(v);
    let s;
    if (a >= 1e8) s = (a / 1e8).toFixed(2) + '亿';
    else if (a >= 1e4) s = (a / 1e4).toFixed(2) + '万';
    else s = a.toFixed(a >= 100 ? 0 : 2);
    return (v < 0 ? '-' : (sign ? '+' : '')) + '¥' + s;
  }

  function kv(k, v, cls) {
    return '<div class="kv-cell"><div class="k">' + esc(k) + '</div>' +
      '<div class="v num ' + (cls || '') + '">' + v + '</div></div>';
  }

  /** 二级页面顶部：返回 + 标题 */
  function pageHead(title, desc) {
    return '<div class="page-head">' +
      '<button class="page-back" data-nav="back" aria-label="返回">' + ICON.back + '</button>' +
      '<div class="page-head-txt">' +
        '<div class="page-head-title">' + esc(title) + '</div>' +
        (desc ? '<div class="page-head-desc">' + esc(desc) + '</div>' : '') +
      '</div></div>';
  }

  /** 设置项行：左侧标签，右侧当前值 + 箭头 */
  function menuRow(opt) {
    const clickable = !!(opt.nav || opt.act);
    return '<button class="menu-row' + (clickable ? '' : ' static') + '"' +
      (opt.nav ? ' data-nav="' + opt.nav + '"' : '') +
      (opt.act ? ' data-act="' + opt.act + '"' : '') + '>' +
      '<span class="menu-label">' + esc(opt.label) +
        (opt.desc ? '<span class="menu-desc">' + esc(opt.desc) + '</span>' : '') + '</span>' +
      (opt.value ? '<span class="menu-value">' + esc(opt.value) + '</span>' : '') +
      (clickable ? '<span class="menu-chev">' + ICON.chevron + '</span>' : '') +
      '</button>';
  }

  /* ==========================================================
   * 持仓视图
   * ========================================================== */
  function renderPortfolio(st) {
    const tab = st.pfTab === 'watch' ? 'watch' : 'hold';
    const wc = (st.watch && st.watch.rows && st.watch.rows.length) || YB.pf.watchList().length;
    const seg = '<div class="segbar">' +
      '<button class="seg' + (tab === 'hold' ? ' on' : '') + '" data-pftab="hold">持仓' +
        (st.pf && st.pf.count ? ' ' + st.pf.count : '') + '</button>' +
      '<button class="seg' + (tab === 'watch' ? ' on' : '') + '" data-pftab="watch">自选观察 ' +
        wc + '</button>' +
      '</div>';
    return seg + (tab === 'watch' ? renderWatch(st) : renderHold(st));
  }

  /** 小圆角筛选片：同一套样式给持仓排序与自选排序用 */
  function chips(items, cur, attr) {
    return '<div class="chips">' + items.map(function (it) {
      return '<button class="chip' + (it[0] === cur ? ' on' : '') + '" data-' + attr + '="' +
        it[0] + '">' + esc(it[1]) + '</button>';
    }).join('') + '</div>';
  }

  /* ---------------- 自选用的迷你走势 ----------------
   * 数据来自打包的 130 根日线（window.KLINES_BUNDLE），零请求零等待。
   * 拿不到就返回空串——宁可少一根线，也不要为它多发一次网络请求。
   */
  function sparkSvg(code, n) {
    const B = window.KLINES_BUNDLE;
    if (!B) return '';
    const arr = B[String(code || '').slice(-6)];
    if (!arr || arr.length < 8) return '';
    const closes = [];
    for (let i = Math.max(0, arr.length - (n || 20)); i < arr.length; i++) {
      const c = +arr[i][4];
      if (c > 0) closes.push(c);
    }
    if (closes.length < 5) return '';
    let hi = -Infinity, lo = Infinity;
    closes.forEach(function (v) { if (v > hi) hi = v; if (v < lo) lo = v; });
    const span = hi - lo || 1;
    const W = 46, H = 20;
    const pts = closes.map(function (v, i) {
      const x = (i / (closes.length - 1)) * W;
      const y = H - ((v - lo) / span) * (H - 4) - 2;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    const up = closes[closes.length - 1] >= closes[0];
    const cls = up ? 'up' : 'down';
    return '<svg class="spark ' + cls + '" viewBox="0 0 ' + W + ' ' + H + '" width="' + W +
      '" height="' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<polyline points="' + pts + '"/></svg>';
  }

  /** 自选身份：是否还留在主线里（决定归到哪一组） */
  function watchIsCore(x) {
    if (x.inPool) return true;
    return (x.tags || []).some(function (t) {
      return /总龙|伴生|卡位|补涨节点|主线|中军|龙头/.test(t);
    });
  }

  /** 自选观察：回答三个问题——它还是不是主线、入池以来对不对、今天怎么走 */
  function renderWatch(st) {
    const w = st.watch || { rows: [] };
    const rows = (w.rows || []).slice();
    const sort = st.watchSort || 'pct';
    const manage = !!st.watchManage;
    const sel = st.watchSel || null;
    const fold = st.watchFold || {};
    const draft = st.watchDraft || '';

    const cmp = {
      pct: function (a, b) { return (b.pct || 0) - (a.pct || 0); },
      since: function (a, b) { return (b.sincePct == null ? -999 : b.sincePct) - (a.sincePct == null ? -999 : a.sincePct); },
      time: function (a, b) { return (b.at || 0) - (a.at || 0); },
      name: function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); }
    }[sort] || function (a, b) { return (b.pct || 0) - (a.pct || 0); };
    rows.sort(cmp);

    const toolbar = '<div class="wtool">' +
      '<div class="wadd">' +
        '<input class="input num" id="wAddInput" inputmode="numeric" maxlength="6" ' +
          'placeholder="输入 6 位代码加自选" value="' + esc(draft) + '">' +
        '<button class="btn btn-primary" data-wadd>添加</button>' +
      '</div>' +
      '<div class="wbar">' +
        chips([['pct', '涨幅'], ['since', '入池'], ['time', '新加入'], ['name', '名称']], sort, 'wsort') +
        '<button class="wtool-btn' + (manage ? ' on' : '') + '" data-wmanage>' +
          (manage ? '完成' : '管理') + '</button>' +
      '</div>' +
    '</div>';

    if (!rows.length) {
      /* loaded=false 时是真在取行情：别把「还没回来」显示成「一只都没有」 */
      if (!w.loaded) {
        return toolbar + '<div class="card"><div class="card-bd"><div class="empty">' +
          ICON.picks + '<div>正在获取自选行情…</div></div></div></div>';
      }
      return toolbar + '<div class="card"><div class="card-bd"><div class="empty">' + ICON.picks +
        '<div>还没有自选<br><span style="font-size:11px">个股页点「加自选」，或在上方输入代码</span></div>' +
        '</div></div></div>' +
        '<div class="notice" style="margin-top:12px">自选只跟身份与盘口，不计盈亏。' +
        '记成本请加到「持仓」。</div>';
    }

    const buildRow = function (x) {
      const cls = U.pctClass(x.pct);
      const on = !!(sel && sel.has(x.code));
      const since = x.sincePct == null ? '' :
        '<i class="wrow-since ' + U.pctClass(x.sincePct) + '">入池 ' + U.fmtPct(x.sincePct) + '</i>';
      const extra = [];
      if (x.seal && x.seal.breaks > 0) {
        extra.push(x.seal.reseals > 0 ? '回封 ' + YB.engine.hhmm(x.seal.lastReseal) : '未回封');
      }
      if (x.tail && x.tail.kind && x.tail.kind !== '平稳') {
        extra.push(x.tail.kind === '压盘' ? '近线回落' : x.tail.kind === '投河' ? '尾盘急跌' : x.tail.kind);
      }
      const tags = (x.tags || []).concat(extra).map(function (t) {
        const hot = /总龙|伴生龙|卡位|补涨节点|主线|中军/.test(t);
        return '<i class="wtag' + (hot ? ' hot' : '') + '">' + esc(t) + '</i>';
      }).join('');
      const spark = sparkSvg(x.code);
      return '<div class="wrow' + (on ? ' sel' : '') + '" data-wcode="' + esc(x.code) + '">' +
        (manage ? '<button class="wchk' + (on ? ' on' : '') + '" data-wsel="' + esc(x.code) +
          '" aria-label="选择">' + ICON.check + '</button>' : '') +
        '<button class="wrow-main" data-kline="' + esc(x.code) + '" data-name="' + esc(x.name) + '">' +
          '<span class="wrow-n">' + esc(x.name) +
            '<em>' + esc(x.code) + (x.boards ? ' · ' + x.boards + '板' : '') + '</em></span>' +
          '<span class="wrow-tags">' + tags + '</span>' +
        '</button>' +
        (spark ? '<span class="wspark">' + spark + '</span>' : '') +
        '<span class="wrow-px"><b class="num ' + cls + '">' +
          (x.price ? x.price.toFixed(2) : '—') + '</b>' +
          '<em class="num ' + cls + '">' + (x.price ? U.fmtPct(x.pct) : '—') + '</em>' +
          since + '</span>' +
        (manage ? '' : '<button class="wrow-add" data-wpos="' + esc(x.code) + '" data-name="' +
          esc(x.name) + '" aria-label="建仓">' + ICON.plus + '</button>') +
      '</div>';
    };

    const core = rows.filter(watchIsCore);
    const rest = rows.filter(function (x) { return !watchIsCore(x); });

    const groupHtml = function (key, title, list, hint) {
      if (!list.length) return '';
      const closed = !!fold[key];
      return '<button class="wgroup" data-wfold="' + key + '">' +
        '<span class="wgroup-t">' + title + '</span>' +
        '<span class="wgroup-n">' + list.length + '</span>' +
        (hint ? '<span class="wgroup-hint">' + hint + '</span>' : '') +
        '<span class="wgroup-chev' + (closed ? '' : ' open') + '">' + ICON.chevron + '</span></button>' +
        (closed ? '' : list.map(buildRow).join(''));
    };

    let body = '';
    if (core.length && rest.length) {
      body = groupHtml('core', '主线在池', core, '') +
        groupHtml('rest', '池外观察', rest, '掉队的、等信号的');
    } else {
      body = rows.map(buildRow).join('');
    }

    const selCount = sel ? sel.size : 0;
    const bar = manage ? '<div class="wmanage">' +
      '<button class="wmanage-all" data-wselall>全选</button>' +
      '<span class="wmanage-n">已选 <b>' + selCount + '</b> / ' + rows.length + '</span>' +
      '<button class="btn danger" data-wdelsel' + (selCount ? '' : ' disabled') + '>移出</button>' +
      '</div>' : '';

    return toolbar +
      '<div class="card wcard"><div class="card-bd" style="padding:0">' + body + '</div></div>' +
      (manage ? '' : '<div class="wfoot">迷你走势为近 20 日收盘 · 自选不计盈亏 · 上限 30 只</div>') +
      /* 管理条是 fixed 的，列表尾要留出它的高度，否则最后一行会被盖住 */
      (manage ? '<div class="wpad"></div>' : '') +
      bar;
  }

  function renderHold(st) {
    const snap = st.pf;
    if (!snap) {
      return '<div class="card"><div class="card-bd"><div class="empty">' +
        ICON.portfolio + '<div>正在获取持仓行情…</div></div></div></div>';
    }
    if (!snap.rows.length) return emptyPortfolio(snap);

    const pnlCls = U.pctClass(snap.totalPnl);
    const todayCls = U.pctClass(snap.totalToday);
    const hasRealized = Math.abs(snap.realizedToday || 0) >= 0.01;
    const over = snap.phaseMax != null && snap.totalWeight > snap.phaseMax + 0.5;

    /* 概览只留三层：今天的钱、累计的钱、仓位还有多少余量。
       原先「市值 → 累计盈亏 → 今日盈亏」三个数字并列，扫一眼分不清哪个是今天。 */
    let html = '<section class="card">' +
      '<div class="pf-hero">' +
        '<div class="pf-head">' +
          '<div>' +
            '<div class="pf-label">持仓市值</div>' +
            '<div class="pf-mv num">' + money(snap.totalMV) + '</div>' +
          '</div>' +
          '<div class="pf-day">' +
            '<div class="pf-day-k">今日</div>' +
            '<div class="pf-day-v num ' + todayCls + '">' + money(snap.totalToday, true) + '</div>' +
            '<div class="pf-day-p num ' + todayCls + '">' + U.fmtPct(snap.todayPct) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="pf-rows">' +
          '<span class="pf-row"><i>累计</i><b class="num ' + pnlCls + '">' +
            money(snap.totalPnl, true) + '</b><em class="num ' + pnlCls + '">' +
            U.fmtPct(snap.totalPnlPct) + '</em></span>' +
          '<span class="pf-row"><i>净盈亏</i><b class="num ' + U.pctClass(snap.netPnlTotal) + '">' +
            money(snap.netPnlTotal, true) + '</b><em>已扣双边费用</em></span>' +
        '</div>' +
        (hasRealized
          ? '<div class="pf-realized">其中已实现 <b class="num ' + U.pctClass(snap.realizedToday) + '">' +
            money(snap.realizedToday, true) + '</b> · 今日清仓计入交割单</div>' : '') +
      '</div>' +
      '<div class="card-bd pf-barbd">' +
        positionBar(snap, over) +
        '<div class="pf-meta num">' + snap.count + ' 只 · ' + snap.winCount + ' 盈 ' +
          snap.loseCount + ' 亏' + (snap.flatCount ? ' ' + snap.flatCount + ' 平' : '') +
          ' · 可用 ' + money(snap.cash) + '</div>' +
      '</div>' +
      '</section>';

    /* 归因：今天赚的钱是哪只票赚的，亏的是哪只亏的 */
    html += contribCard(snap);

    /* 体检：把持仓和情绪阶段、止损纪律对一遍 */
    const issues = YB.pf.audit(snap);
    if (issues.length) {
      html += '<div class="audit">' + issues.map((i) =>
        '<div class="audit-item ' + i.level + '">' +
          '<span class="audit-mark"></span>' +
          '<span class="audit-txt"><b>' + esc(i.title) + '</b>' + esc(i.desc) + '</span>' +
        '</div>').join('') + '</div>';
    }

    const sortKey = st.pfSort || 'mv';
    const sorted = sortRows(snap.rows, sortKey);
    html += '<section class="card" style="margin-top:12px">' +
      '<div class="card-hd"><div class="card-title">持仓明细</div>' +
        '<div class="card-sub">点开看费用与保本价</div></div>' +
      '<div class="pftool">' +
        chips([['mv', '市值'], ['today', '今日'], ['pnl', '盈亏'], ['risk', '距止损']], sortKey, 'pfsort') +
      '</div>' +
      '<div style="padding:0">' + sorted.slice(0,st.holdLimit||40).map((r) => posRow(r)).join('') + '</div></section>'+
      (sorted.length>(st.holdLimit||40)?'<button class="btn btn-block" data-list-more="holdLimit">继续显示持仓</button>':'');

    /* 交割单：胜率单看会骗人，把盈亏比与平均持有一起放出来 */
    const rz = YB.pf.closedStats();
    if (rz.count) {
      const shown = rz.list.slice(0,st.closedAll?(st.closedLimit||40):5);
      const payoffTxt = rz.payoff === Infinity ? '—' : rz.payoff.toFixed(1);
      html += card('交割单', '已实现 ' + money(rz.total, true) + ' · ' + rz.count + ' 笔',
        '<div class="close-stats">' +
          '<span><i>胜率</i><b class="num">' + rz.winRate.toFixed(0) + '%</b></span>' +
          '<span><i>盈亏比</i><b class="num">' + payoffTxt + '</b></span>' +
          '<span><i>平均持有</i><b class="num">' + rz.avgHold.toFixed(0) + ' 天</b></span>' +
        '</div>' +
        shown.map((r) => {
          const d = YB.pf.holdDays(r);
          return '<div class="close-row">' +
            '<span class="close-name">' + esc(r.name) +
              (r.partial ? '<i class="close-tag">减仓</i>' : '') + '</span>' +
            '<span class="close-meta num">' + r.cost.toFixed(2) + ' → ' + r.exitPrice.toFixed(2) +
              (d != null ? ' · ' + d + '天' : '') + '</span>' +
            '<span class="close-pnl num ' + U.pctClass(r.pnl) + '">' + money(r.pnl, true) + '</span>' +
          '</div>';
        }).join('') +
        (rz.count > 5
          ? '<button class="close-more" data-closedall>' +
            (st.closedAll ? '收起' : '展开 ' + rz.count + ' 笔') + '</button>' : '')+
        (st.closedAll&&rz.list.length>shown.length?'<button class="btn btn-block" data-list-more="closedLimit">继续显示交割单</button>':''),
        { tight: true });
    }

    html += '<button class="btn btn-primary btn-block" id="btnAddPos" style="margin-top:4px">' +
      ICON.plus + ' 添加持仓</button>';

    if (!st.pfLoading && snap.quoted < snap.count) {
      html += '<div class="notice" style="margin-top:12px">' +
        (snap.count - snap.quoted) + ' 只标的暂未取到行情（停牌或代码有误），先按成本价计入。</div>';
    }
    return html;
  }

  /** 排序：和表头筛选片一一对应 */
  function sortRows(rows, key) {
    const r = rows.slice();
    if (key === 'today') r.sort((a, b) => b.todayPnl - a.todayPnl);
    else if (key === 'pnl') r.sort((a, b) => b.pnl - a.pnl);
    else if (key === 'risk') r.sort((a, b) => a.toStopPct - b.toStopPct);
    else r.sort((a, b) => b.marketValue - a.marketValue);
    return r;
  }

  /**
   * 今日归因：一条横条 = 一只票今天的盈亏，长度按绝对值归一。
   * 只回答「钱从哪来」，不做评价；超过 4 只时其余合并成一行。
   */
  function contribCard(snap) {
    const rows = snap.rows.filter((r) => r.hasQuote && Math.abs(r.todayPnl) >= 1);
    if (rows.length < 2 || Math.abs(snap.todayPnlHold) < 1) return '';
    rows.sort((a, b) => Math.abs(b.todayPnl) - Math.abs(a.todayPnl));
    const max = Math.abs(rows[0].todayPnl) || 1;
    const top = rows.slice(0, 4);
    const rest = rows.slice(4);
    const restSum = rest.reduce((s, r) => s + r.todayPnl, 0);

    const line = function (name, v, code) {
      const w = Math.max(3, Math.abs(v) / max * 100);
      return '<div class="contrib-row">' +
        '<span class="contrib-n">' + esc(name) + '</span>' +
        '<span class="contrib-track"><i class="' + U.pctClass(v) + '" style="width:' + w + '%"></i></span>' +
        '<span class="contrib-v num ' + U.pctClass(v) + '">' + money(v, true) + '</span>' +
        '</div>';
    };

    return '<section class="card" style="margin-top:12px">' +
      '<div class="card-hd"><div class="card-title">今日归因</div>' +
        '<div class="card-sub">持仓 ' + money(snap.todayPnlHold, true) +
        (Math.abs(snap.realizedToday) >= 0.01 ? ' · 已实现 ' + money(snap.realizedToday, true) : '') +
        '</div></div>' +
      '<div class="card-bd tight">' +
        top.map((r) => line(r.name, r.todayPnl, r.code)).join('') +
        (rest.length ? line('其余 ' + rest.length + ' 只', restSum) : '') +
      '</div></section>';
  }

  function emptyPortfolio(snap) {
    return '<div class="card"><div class="card-bd">' +
      '<div class="empty" style="padding:34px 16px 22px">' + ICON.portfolio +
      '<div style="font-size:14px;color:var(--text);margin-bottom:8px">还没有持仓记录</div>' +
      '<div style="line-height:1.8">只记龙一和中军，首仓 10% 试错<br>' +
      '跌破止损线会自动标红提醒</div></div>' +
      '<button class="btn btn-primary btn-block" id="btnAddPos">' + ICON.plus + ' 添加持仓</button>' +
      '</div></div>' +
      '<div class="card" style="margin-top:12px"><div class="card-bd" style="padding:0">' +
        menuRow({ label: '总资金', desc: '仓位占比的分母', value: money(snap.capital), act: 'capital' }) +
      '</div></div>' +
      '<div class="notice" style="margin-top:12px">本地保存，不上传服务器；同一标的多次买入自动合并成本。</div>';
  }

  /** 仓位进度条：填充 = 当前仓位，竖线 = 情绪阶段上限 */
  function positionBar(snap, over) {
    const w = Math.max(0, Math.min(100, snap.totalWeight));
    const max = snap.phaseMax;
    return '<div class="pos-bar">' +
      '<i class="pos-bar-fill' + (over ? ' over' : '') + '" style="width:' + w + '%"></i>' +
      (max != null && max > 0 && max < 100
        ? '<span class="pos-bar-mark" style="left:' + max + '%"></span>' : '') +
      '</div>' +
      '<div class="pos-bar-legend">' +
        '<span>总仓位 <b class="' + (over ? 'up' : '') + '">' + snap.totalWeight.toFixed(1) + '%</b></span>' +
        (max != null ? '<span>' + esc(snap.phaseName) + '上限 ' + max + '%</span>' : '') +
        '<span class="pos-bar-cap" data-act="capital">总资金 ' + money(snap.capital) + ' ›</span>' +
      '</div>';
  }

  /**
   * 持仓行：不展开也能回答「今天涨没涨、仓位多重、离止损还有多远」。
   * 展开后只留费用/保本价/市值这些低频但必须能查到的数。
   */
  function posRow(r) {
    const cls = U.pctClass(r.pnl);
    const dayCls = U.pctClass(r.todayPct);
    const bad = r.status === 'stop';
    const near = r.status === 'near';
    const w = Math.max(2, Math.min(100, r.share || 0));
    return '<div class="stock pos" data-pos="' + r.id + '">' +
      '<div class="stock-main">' +
        '<div class="stock-id">' +
          '<div class="stock-name">' + esc(r.name) +
            '<span class="stock-code">' + esc(r.code) + '</span>' +
            (bad ? '<span class="tag hot">已破止损</span>' :
             near ? '<span class="tag warn">逼近止损</span>' : '') +
          '</div>' +
          '<div class="pos-sub num">' + r.shares + ' 股 · 成本 ' + r.cost.toFixed(2) +
            ' · 现价 ' + r.price.toFixed(2) + '</div>' +
        '</div>' +
        '<div class="stock-right">' +
          '<div class="stock-price num ' + cls + '">' + money(r.pnl, true) + '</div>' +
          '<div class="stock-pct num ' + cls + '">' + U.fmtPct(r.pnlPct) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="pos-meter">' +
        '<span class="pos-meter-track"><i style="width:' + w + '%"></i></span>' +
        '<span class="pos-meter-k num">仓位 ' + r.share.toFixed(1) + '%</span>' +
        '<span class="pos-meter-k num ' + dayCls + '">今日 ' + U.fmtPct(r.todayPct) + '</span>' +
        '<span class="pos-meter-k num ' + (r.toStopPct < 3 ? 'up' : '') + '">距止损 ' +
          r.toStopPct.toFixed(1) + '%</span>' +
      '</div>' +
      '<div class="stock-detail">' +
        '<div class="kv">' +
          kv('保本价', r.breakeven.toFixed(2), r.price >= r.breakeven ? '' : 'down') +
          kv('净盈亏', money(r.netPnl, true), U.pctClass(r.netPnl)) +
          kv('费用', r.fees.toFixed(2) + ' 元') +
          kv('止损价', r.stopPrice.toFixed(2), bad ? 'down' : '') +
          kv('市值', money(r.marketValue)) +
          kv('成本额', money(r.costValue)) +
        '</div>' +
        (r.note ? '<div class="pos-note">' + esc(r.note) + '</div>' : '') +
        '<div class="pos-actions">' +
          '<button class="btn" data-pos-act="add">加仓</button>' +
          '<button class="btn" data-pos-act="reduce">减仓</button>' +
          '<button class="btn" data-pos-act="close">清仓</button>' +
        '</div>' +
        '<div class="pos-actions sub">' +
          '<button class="btn" data-kline="' + esc(r.code) + '" data-name="' + esc(r.name) + '">K线</button>' +
          '<button class="btn" data-pos-act="edit">编辑</button>' +
          '<button class="btn danger" data-pos-act="del">删除</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ==========================================================
   * K 线详情页
   * ========================================================== */
  /* ==========================================================
   * 个股页
   *
   * 设计原则：用布局表达层级，不用文字解释。
   *   价格最大 → 决策次之 → 图表最大面积 → 指标网格最小
   * 卡片标题、副标题、说明段落、图例标签全部去掉，
   * 因为「需要解释才看得懂」本身就是布局没做好的证据。
   * ========================================================== */

  const VERDICT_CLS = { buy: 'warn', watch: 'warn', avoid: 'mute' };

  /**
   * 价格行：现价 + 涨跌幅 + 两个当前最相关的指标。
   * 指标随模式切换——分时看均价/高低（判日内买卖力道），
   * 日K 看换手/量比（判量能是否配合）。不放无关数字。
   */
  function pxRow(q, price, pct, cls, k, mode) {
    const f = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); };
    const extras = [];

    if (mode === 'minute' && k && k.minute && k.minute.length > 2) {
      const pts = k.minute;
      let last = pts[pts.length - 1];
      let hi = -Infinity, lo = Infinity;
      pts.forEach(function (p) {
        if (p.price > hi) hi = p.price;
        if (p.price < lo) lo = p.price;
      });
      const avgCls = last.avg && last.price >= last.avg ? 'up' : 'down';
      extras.push('均价 <b class="' + avgCls + '">' + f(last.avg) + '</b>');
      extras.push('高 <b>' + f(hi) + '</b>');
      extras.push('低 <b>' + f(lo) + '</b>');
    } else if (q) {
      if (q.turnover > 0) extras.push('换手 <b>' + f(q.turnover, 1) + '%</b>');
      if (q.volRatio > 0) extras.push('量比 <b>' + f(q.volRatio, 2) + '</b>');
    }

    return '<div class="px-row">' +
      '<div class="px-main">' +
        '<span class="px-price num ' + cls + '">' + f(price) + '</span>' +
        '<span class="px-pct num ' + cls + '">' + U.fmtPct(pct) + '</span>' +
      '</div>' +
      (extras.length ? '<div class="px-ex num">' + extras.join('　') + '</div>' : '') +
      '</div>';
  }

  /** 决策：一行结论 + 三个执行价；其余理由默认收起，点一下展开 */
  function decisionBar(a, k) {
    const plan = a.plan;
    const vc = VERDICT_CLS[a.verdict] || 'mute';
    const reasons = a.reasons || [];
    const lead = reasons[0] || '';
    const rest = reasons.slice(1);
    const off = plan.suggested === 0 ? ' off' : '';
    const open = k && k.reasonOpen;

    return '<div class="dv' + (rest.length ? ' has-more' : '') + '" data-dcard="toggle">' +
      '<div class="dv-line">' +
        '<b class="dv-v ' + vc + '">' + esc(a.verdictText) + '</b>' +
        (lead ? '<span class="dv-r">' + esc(lead) + '</span>' : '') +
        (rest.length ? '<span class="dv-t">' + (open ? '收起' : '展开') + '</span>' : '') +
      '</div>' +
      (open && rest.length
        ? '<div class="dv-rs">' + rest.map((r) => '<div>' + esc(r) + '</div>').join('') + '</div>'
        : '') +
      '<div class="dv-nums">' +
        '<span class="dv-n"><em>止损</em><b class="num down">' + YB.util.fmtPrice(plan.stopPrice) + '</b></span>' +
        '<span class="dv-n"><em>目标</em><b class="num up">' + YB.util.fmtPrice(plan.target1) + '</b></span>' +
        '<span class="dv-n"><em>模拟新增</em><b class="num' + off + '">' + plan.suggested + '%</b></span>' +
      '</div>' +
      '</div>';
  }

  /**
   * 指标网格：按语义分组（位置筹码 / 关键价位 / 强弱板块 / 涨停基因）。
   * 早期 12 个格子一字排开不带分组说明，「成本」「RS」这类标签让
   * 不熟悉口径的人没法把三格数字读成一个意思——分节后每组回答一个问题。
   */
  function dataGrid(a, k) {
    const p = a.position || {};
    const t = a.tech || {};
    const g = a.gene || {};
    const rs = a.rs || {};
    const c = k.chips || null;
    const vv = p.vol || {};

    const f = function (v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); };
    const sg = function (v, d) { return v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + f(v, d) + '%'; };
    const cell = function (k2, v, cls) {
      return '<span class="dg-c"><em>' + esc(k2) + '</em><b class="num ' + (cls || '') + '">' + v + '</b></span>';
    };

    const groups = [];

    /* 位置与筹码 */
    groups.push({ cap: '位置与筹码 · 近60日', row:
      cell('量价均值', p.vwap60 == null ? '—' : f(p.vwap60)) +
      cell('偏离成本', p.devFromCost == null ? '—' : sg(p.devFromCost, 1),
        p.devFromCost > 25 ? 'warnc' : '') +
      (c ? cell('获利盘', Math.round(c.profitRatio * 100) + '%',
        c.profitRatio >= 0.7 ? 'up' : c.profitRatio <= 0.3 ? 'down' : '')
        : cell('分位', p.pos60 == null ? '—' : Math.round(p.pos60 * 100) + '%'))
    });

    /* 关键价位 */
    groups.push({ cap: '关键价位', row:
      cell('压力', t.resistance == null ? '—' : f(t.resistance), 'warnc') +
      cell('支撑', t.support == null ? '—' : f(t.support)) +
      cell('均线', esc(t.align || '—'),
        t.align === '多头排列' ? 'up' : t.align === '空头排列' ? 'down' : '')
    });

    /* 强弱与板块 */
    groups.push({ cap: '强弱与板块', row:
      cell('20日RS', rs.rs == null ? '—' : f(rs.rs, 2),
        rs.rs >= 1.05 ? 'up' : rs.rs <= 0.95 ? 'down' : '') +
      cell('量能倍数', vv.r60 == null ? '—' : f(vv.r60, 1) + 'x',
        vv.r60 > 1.8 ? 'warnc' : '') +
      ((a.sectorMemberships || []).length>1 ? a.sectorMemberships.map(s=>cell('板块位次',esc(s.name)+' '+s.rank+'/'+s.total)).join('') : a.sector ? cell('板块地位', esc(a.sector.name) + ' ' + a.sector.rank + '/' + a.sector.total)
        : cell('集中度', c && c.concentration != null ? f(c.concentration, 1) + '%' : '—'))
    });

    /* 涨停基因 */
    if (g.count != null) {
      groups.push({ cap: '涨停基因 · 近1年', row:
        cell('涨停次数', g.count + '次') +
        cell('次日溢价', g.avgNext == null ? '—' : sg(g.avgNext, 1),
          g.avgNext >= 2 ? 'up' : g.avgNext < 0 ? 'down' : '') +
        cell('连板率', g.continueRate == null ? '—' : Math.round(g.continueRate * 100) + '%')
      });
    }

    return '<div class="dg">' + groups.map(function (gp) {
      return '<div class="dg-g"><div class="dg-cap">' + esc(gp.cap) + '</div>' +
        '<div class="dg-r">' + gp.row + '</div></div>';
    }).join('') + '</div>';
  }

  /** 主图切换：分时 / 日K / 周K / 月K；切周期拉数据时按钮先亮（pending） */
  function chartSwitch(mode, pending) {
    const items = [['minute', '分时'], ['day', '日K'], ['week', '周K'], ['month', '月K']];
    const on = pending || mode;
    return '<div class="cs">' + items.map(function (m) {
      return '<button data-chart="' + m[0] + '" class="' + (on === m[0] ? 'on' : '') + '">' +
        m[1] + '</button>';
    }).join('') + '</div>';
  }

  function renderKline(st) {
    const k = st.kline;
    if (!k) return pageHead('K线', '') + skeletonBlock();

    /* 头部给板块语境：代码之外带上板块内审美排名，一眼知道这只票的身份 */
    const A0 = k.analysis;
    /* 走到同花顺兜底时要标出来：备用源的量价是聚合/不复权口径，
       不能和主源的数据混着看而不自知 */
    const curBars = (k.bars && k.bars[k.period]) || null;
    const srcTag = (curBars && curBars.source === 'ths') ? ' · 备用源'
      : (curBars && curBars.source === 'bundle') ? ' · 本地快照' : '';
    const headDesc = k.isIndex ? '指数走势'
      : (k.code + ((A0 && A0.sector)
        ? ' · ' + A0.sector.name + ' #' + A0.sector.rank + '/' + A0.sector.total
        : '') + srcTag);
    const inWatch = YB.pf.watchHas(k.code);
    const head = pageHead(k.name || k.code, headDesc) +
      '<div class="row-actions"><button class="btn btn-ghost' + (inWatch ? ' on' : '') +
        '" data-watch-toggle="' + esc(k.code) + '" data-name="' + esc(k.name || k.code) + '">' +
        (inWatch ? '★ 已自选' : '☆ 加自选') + '</button></div>';
    if (k.loading) return head + skeletonBlock();
    if (k.error || !k.view || k.view.length < 2) {
      return head + '<div class="chart-box"><div class="empty">' + ICON.empty +
        '<div>' + esc(k.error || '暂无数据') + '</div>' +
        '<button class="btn" data-kline="' + esc(k.code) + '" data-name="' + esc(k.name || k.code) +
        '" style="margin-top:14px">重新加载</button></div></div>';
    }

    const q = k.quote;
    const bars = k.view;
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2] || last;
    const price = q && q.price > 0 ? q.price : last.close;
    const pct = q ? q.pct : (prev.close > 0 ? (last.close / prev.close - 1) * 100 : 0);
    const cls = U.pctClass(pct);
    const A = k.analysis;
    const mode = k.chart || 'day';

    return head +
      pxRow(q, price, pct, cls, k, mode) +
      (A ? decisionBar(A, k) + membershipHtml(A) : '') +
      chartSwitch(mode, k.chartPending) +
      '<div class="chart-box' + (mode === 'minute' ? ' is-minute' : '') +
        (k.chartPending ? ' is-switching' : '') +
        '"><canvas id="mainChart"></canvas></div>' +
      (mode !== 'minute'
        ? '<div class="cz"><button data-zoom="out">−</button><button data-zoom="in">+</button></div>' +
          /* 筹码分布独立成卡片：早期叠加在主图右侧的筹码带与蜡烛
             连成一片分不清边界，现在主图归主图、筹码归筹码 */
          '<div class="chart-box chip-box">' +
          '<canvas id="chipChart"></canvas></div>'
        : '') +
      (A ? dataGrid(A, k) : '');
  }

  /** 审美三要素摘要：题材地位（主线特征数）/ 想象力 / 筹码干净度（板块内炸板均值） */
  function aestheticSummaryRow(st, d) {
    const map = st && st.market && st.market.mainlineMap;
    const ml = map ? map[d.name] : null;
    let breakSum = 0;
    d.list.forEach(function (x) { breakSum += (x.breakTimes || 0); });
    const breakAvg = d.count ? breakSum / d.count : 0;
    const chips = breakAvg <= 0.5 ? '干净' : breakAvg <= 1.5 ? '一般' : '偏乱';
    return '<div class="kv" style="margin-top:10px">' +
      kv('主线', ml ? ml.featureCount + '/6 特征' + (ml.isMainline ? '' : '（支线）') : '支线',
        ml && ml.isMainline ? 'mainline-gold' : '') +
      kv('想象力', ml ? ml.imagination : '—') +
      kv('筹码', chips, chips === '偏乱' ? 'warnc' : '') +
      '</div>' + (ml && ml.breadth ? '<div class="notice-inline">' + esc(ml.breadth.text) + '</div>' : '');
  }

  /** 板块榜行构建：市场页预览与二级页共用，mainline 金色标识内置 */
  function sectorBoardHtml(m, limit) {
    /* 题材口径下"其他"是没归到任何概念的散票，放在榜上会挤掉真正的题材名次 */
    const sectors = (m.sectors || []).filter(function (s) {
      return !(m.conceptMode && s.name === '其他');
    });
    const mainlineMap = m.mainlineMap || {};
    const isMain = function (s) {
      return !!(mainlineMap[s.name] && mainlineMap[s.name].isMainline);
    };
    const ordered = sectors.slice().sort(function (a, b) {
      return (Number(isMain(b)) - Number(isMain(a))) ||
        ((mainlineMap[b.name] ? mainlineMap[b.name].featureCount : 0) -
         (mainlineMap[a.name] ? mainlineMap[a.name].featureCount : 0)) ||
        (b.count - a.count);
    });
    const max = ordered[0] ? ordered[0].count || 1 : 1;
    const rows = ordered.slice(0, limit || ordered.length).map((s) => {
      const w = Math.max(8, (s.count / max) * 100);
      return '<button class="bar-item bar-btn" data-sector="' + esc(s.name) + '">' +
        '<span class="bar-name' + (isMain(s) ? ' is-mainline' : '') + '" title="' +
          esc(s.name) + '">' + esc(s.name) + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + w + '%"></span>' +
          '<span class="bar-cnt">' + s.count + '</span></span>' +
        '<span class="bar-leader' + (mainlineMap[s.name] && mainlineMap[s.name].breadth && mainlineMap[s.name].breadth.pct != null ? ' has-breadth' : '') + '">' + esc(s.leader ? s.leader.name : '') +
          (mainlineMap[s.name] && mainlineMap[s.name].breadth && mainlineMap[s.name].breadth.pct != null
            ? '<small class="sector-breadth ' + (mainlineMap[s.name].breadth.pause ? 'down' : 'up') + '">整体 ' +
              U.fmtPct(mainlineMap[s.name].breadth.pct) + (mainlineMap[s.name].breadth.pause ? ' · 待扩散' : '') + '</small>' : '') + '</span>' +
        '<span class="bar-chev">' + ICON.chevron + '</span>' +
        '</button>';
    }).join('');
    return {
      html: '<div class="bar-list">' + rows + '</div>' + (ordered.length > 1 ? '<div class="footer-note">家数不可相加</div>' : ''),
      count: ordered.length,
      hasMain: ordered.some(isMain)
    };
  }

  /** 题材榜二级页：全部板块（有概念数据时按题材，否则退回行业口径） */
  function renderSectorList(st) {
    const m = st.market || {};
    const sec = sectorBoardHtml(m, 0);
    const title = m.conceptMode ? '题材涨停榜' : '板块涨停榜';
    let html = pageHead(title, sec.count + ' 个板块 · 点板块看个股排名');
    if (!sec.count) {
      return html + '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
        '<div>今日暂无板块数据</div></div></div></div>';
    }
    html += '<section class="card">' + sec.html + '</section>' +
      '<div class="notice" style="margin-top:12px">金色 = 主线题材（命中 3 个特征以上）。</div>';
    return html;
  }

  /** 涨停梯队二级页：某一档连板的个股列表（buildLadder 已按封单额降序排好） */
  function renderLadderPage(st) {
    const sub = st.stack && st.stack[st.stack.length - 1];
    const boards = sub && sub.boards;
    const ladder = (st.market && st.market.ladder) || [];
    const group = ladder.filter((l) => l.boards === boards)[0];
    const list = (group && group.list) || [];

    let html = pageHead(boards + ' 板梯队', list.length + ' 只 · 点股票看K线');

    if (!list.length) {
      return html + '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
        '<div>该档暂无个股<br><span style="font-size:11px">可能已断板，或数据仍在刷新</span>' +
        '</div></div></div></div>';
    }

    const sealTotal = list.reduce(function (s, x) { return s + (x.sealAmount || 0); }, 0);
    const firstSeal = list.reduce(function (m, x) {
      return (x.firstSeal > 0 && x.firstSeal < m) ? x.firstSeal : m;
    }, 240000);
    const firstSealText = firstSeal > 0 && firstSeal < 240000
      ? ('0' + Math.floor(firstSeal / 10000)).slice(-2) + ':' +
        ('0' + Math.floor((firstSeal % 10000) / 100)).slice(-2)
      : '—';

    html += '<div class="card"><div class="card-bd" style="padding:14px 16px">' +
      '<div class="kv" style="grid-template-columns:repeat(3,1fr)">' +
        kv('该档个股', list.length + ' 只') +
        kv('封单合计', U.fmtAmount(sealTotal)) +
        kv('首封最早', firstSealText) +
      '</div></div></div>';

    html += '<section class="card"><div class="ladder-list">' +
      list.map(ladderRow).join('') + '</div></section>';
    return html;
  }

  function renderSector(st) {
    const sub = st.stack && st.stack[st.stack.length - 1];
    const name = sub && sub.key;
    const pool = (st.short && st.short.list) || [];
    const d = name ? YB.engine.sectorDetail(name, pool, st.hotBridged || st.hotList || []) : null;

    if (!d) {
      const loading = !st.short;
      return pageHead(name || '板块', '') +
        '<div class="card"><div class="card-bd"><div class="empty">' + ICON.empty +
        '<div>' + (loading
          ? '正在加载该板块个股…'
          : '没有该板块的标的<br>可能已断板或数据尚未更新') +
        '</div></div></div></div>';
    }

    let html = pageHead(d.name,
      d.limitUpCount + ' 只涨停' +
      (d.count > d.limitUpCount ? ' · ' + (d.count - d.limitUpCount) + ' 只强势' : '') +
      (d.maxBoards > 0 ? ' · ' + d.maxBoards + ' 板最高' : ''));

    /* 汇总 */
    html += '<div class="card"><div class="card-bd" style="padding:14px 16px">' +
      '<div class="kv" style="grid-template-columns:repeat(3,1fr)">' +
        kv('涨停 / 强势', d.limitUpCount + ' / ' + (d.count - d.limitUpCount)) +
        kv('最高板', d.maxBoards + ' 板') +
        kv('板块成交', U.fmtAmount(d.amount)) +
      '</div>' +
      aestheticSummaryRow(st, d) +
      '</div></div>';

    /* 成员 */
    html += '<section class="card">' + d.list.map(function (x, i) {
      return aesRow(x, i);
    }).join('') + '</section>';

    return html;
  }

  /** 审美分等级色 */
  function aesCls(g) {
    return g === 'S' ? ' s' : g === 'A' ? ' a' : g === 'B' ? ' b' : '';
  }

  function aesRow(x, i) {
    const cls = U.pctClass(x.pct);
    const parts = x.aesParts || {};
    return '<button class="aes-row" data-kline="' + esc(x.code) +
      '" data-name="' + esc(x.name) + '">' +
      '<span class="aes-rank">' + (i + 1) + '</span>' +
      '<span class="aes-mid">' +
        '<span class="aes-name">' + esc(x.name) +
          '<em class="aes-grade' + aesCls(x.aesGrade) + '">' + x.aesGrade + '</em>' +
          (x.isLeader ? '<em class="aes-tag">龙头</em>' : '') +
        '</span>' +
        '<span class="aes-meta">' + esc(x.code) +
          (x.boards > 0 ? ' · ' + x.boards + ' 板' : ' · 未涨停') +
          (x.breakTimes > 0 ? ' · 炸' + x.breakTimes : '') +
        '</span>' +
        '<span class="aes-bars">' +
          [['pos', 30], ['pop', 25], ['seal', 20], ['time', 15], ['turn', 10]].map(function (d) {
            const w = Math.round(Math.min((parts[d[0]] || 0) / d[1], 1) * 100);
            return '<i class="aes-bar" style="width:' + Math.max(w, 2) + '%"></i>';
          }).join('') +
        '</span>' +
      '</span>' +
      '<span class="aes-right">' +
        '<span class="aes-score num">' + x.aes + '</span>' +
        '<span class="aes-pct num ' + cls + '">' + U.fmtPct(x.pct) + '</span>' +
        '<span class="aes-seal num">封 ' + U.fmtAmount(x.sealAmount) + '</span>' +
      '</span>' +
      '</button>';
  }

  function renderSettings(st) {
    const ver=YB.update?YB.update.current():{name:'—'};
    let html=card('本机数据','导出后可直接在电脑分析',
      '<button class="btn btn-primary btn-block" data-export-analysis>导出电脑分析包</button>'+
      '<div class="footer-note" style="padding-top:8px">CSV表格 · 原始JSON · 模拟实验日志</div>');
    html+='<section class="card" style="padding:0">'+
      menuRow({label:'导出与备份',desc:'查看数据范围、备份或恢复',nav:'data'})+
      menuRow({label:'风控与纪律',desc:'仓位、止损与执行清单',nav:'risk'})+
      menuRow({label:'设置',desc:'资金、费率、自动刷新与外观',nav:'advanced'})+
      menuRow({label:'软件更新',value:'v'+ver.name,nav:'update'})+
      menuRow({label:'关于',desc:'模型与使用说明',nav:'about'})+'</section>';
    return html;
  }
  function renderSettingsSub(st) {
    const sub=st.stack&&st.stack[st.stack.length-1];
    if(!sub)return renderSettings(st);
    if(sub.name==='risk')return renderRisk(st);
    if(sub.name==='sectors')return renderSectorList(st);
    if(sub.name==='data'||sub.name==='datasource')return renderDataPage(st);
    if(sub.name==='advanced')return renderAdvancedPage();
    if(sub.name==='about')return renderAboutPage();
    if(sub.name==='update')return renderUpdatePage();
    return renderSettings(st);
  }
  function renderDataPage(st) {
    const days=YB.ledger?YB.ledger.dates().length:0;
    let html=pageHead('导出与备份','本机生成，选择位置保存');
    html+=card('电脑分析包','ZIP · 解压即可用',
      '<div class="notice">持仓、交割单、自选、每日判断与行情缓存分表导出。保留原始JSON和字段说明。</div>'+
      '<button class="btn btn-primary btn-block" style="margin-top:10px" data-export-analysis>导出电脑分析包</button>'+
      '<div class="footer-note" style="padding-top:8px">持仓 '+YB.pf.list().length+' 只 · 交割 '+YB.pf.closedList().length+' 笔 · 判定记录 '+days+' 天</div>');
    html+=card('备份与恢复','换设备或重装前使用',
      '<div class="pos-actions"><button class="btn" data-backup="export">保存备份</button><button class="btn" data-backup="import">恢复备份</button></div>');
    html+='<details class="card"><summary style="padding:14px">维护</summary><div class="card-bd">'+
      '<button class="btn btn-block" data-act="clearcache">清理行情缓存</button>'+
      '<button class="btn btn-block danger-outline" data-act="resetall" style="margin-top:10px">重置本机数据</button></div></details>';
    return html;
  }
  function renderAdvancedPage() {
    const capital=U.store.get('capital',100000),stop=U.store.get('stopPct',6),rate=YB.pf.feeRate(),theme=U.Theme.get();
    let html=pageHead('设置','常用设置');
    html+='<section class="card" style="padding:0">'+
      menuRow({label:'总资金',value:money(capital),act:'capital'})+
      menuRow({label:'计划止损',value:stop+'%',act:'stop'})+
      '<div class="switch-row" style="padding:12px 14px"><div class="switch-label">自动刷新<div class="switch-desc">盘中每30秒更新</div></div>'+
      '<button class="btn" data-toggle="autoRefresh">'+(U.store.get('autoRefresh',true)?'已开启':'已关闭')+'</button></div></section>';
    html+=card('交易费率',null,'<div class="radio-group">'+Object.keys(YB.pf.FEE_PRESETS).map(k=>
      '<button data-feerate="'+k+'" class="'+(rate.key===k?'on':'')+'">'+esc(YB.pf.FEE_PRESETS[k].name)+'</button>').join('')+'</div>',{tight:true});
    html+=card('外观',null,'<div class="radio-group">'+['auto','light','dark'].map(k=>
      '<button data-theme-pref="'+k+'" class="'+(theme===k?'on':'')+'">'+({auto:'跟随系统',light:'亮色',dark:'暗色'})[k]+'</button>').join('')+'</div>',{tight:true});
    return html;
  }

  /**
   * 软件更新。
   *
   * 只在「能升级」或「刚失败」时多说一句，其余状态只留一行版本对比。
   * 更新这件事不该占用户注意力，能升就升，升完就走。
   */
  function renderUpdatePage() {
    const up = YB.update;
    if (!up) {
      return pageHead('软件更新', '') +
        '<div class="card"><div class="card-bd"><div class="empty">当前环境不支持应用内更新</div></div></div>';
    }

    const cur = up.current();
    const sm = up.summary();
    const s = up.state;
    const lat = sm.latest;

    let html = pageHead('软件更新', 'v' + cur.name);

    html += '<div class="up-head">' +
      '<span class="up-v">v' + esc(cur.name) + '</span>' +
      (lat
        ? '<span class="up-sep">' + (sm.hasUpdate ? '→' : '·') + '</span>' +
          '<span class="up-v' + (sm.hasUpdate ? ' new' : '') + '">v' + esc(lat.versionName) + '</span>'
        : '') +
      '</div>';

    if (s.checking) {
      html += '<div class="up-tip">正在检查…</div>';
    } else if (s.error) {
      html += '<div class="up-tip bad">' + esc(s.error) + '</div>';
    } else if (sm.hasUpdate) {
      html += '<div class="up-tip">有新版本可用</div>';
    } else if (lat) {
      html += '<div class="up-tip ok">已是最新</div>';
    }

    if (sm.hasUpdate && sm.notes.length) {
      html += '<ul class="up-notes">' + sm.notes.map(function (n) {
        return '<li>' + esc(n) + '</li>';
      }).join('') + '</ul>';
    }

    if (s.downloading) {
      const pct = s.total > 0 ? Math.min(100, Math.round(s.done / s.total * 100)) : 0;
      html += '<div class="up-prog"><i style="width:' + (s.total > 0 ? pct : 18) + '%"></i></div>' +
        '<div class="up-tip">' + esc(s.stage || '下载中') +
        (s.total > 0 ? ' ' + pct + '%' : '') + '</div>';
    }
    if (s.installError) {
      html += '<div class="up-tip bad">' + esc(s.installError) + '</div>';
    }

    html += '<div class="up-acts">';
    if (sm.hasUpdate && !s.downloading) {
      html += '<button class="btn btn-primary btn-block" data-up="install">下载并安装</button>';
    }
    html += '<button class="btn btn-block" data-up="check"' +
      (s.checking ? ' disabled' : '') + '>' + (s.checking ? '检查中…' : '检查更新') + '</button>';
    if (!up.hasNative()) {
      html += '<button class="btn btn-block" data-up="page">打开发布页</button>';
    } else if (sm.hasUpdate) {
      html += '<button class="btn btn-block" data-up="page">下载不畅？打开发布页</button>';
    }
    html += '</div>';

    if (lat) {
      const bits = [];
      if (lat.size) bits.push((lat.size / 1024).toFixed(0) + ' KB');
      if (lat.releasedAt) bits.push(String(lat.releasedAt).slice(0, 10));
      if (sm.from) bits.push('源 ' + sm.from);
      if (bits.length) html += '<div class="up-meta">' + bits.join(' · ') + '</div>';
    }

    /* 2026-11-28:渠道优先级上屏——Gitee 是国内第一优先渠道(清单与下载均首位),
       旧版本曾静默失灵(线上清单停在 1.2.4 没人同步),让用户看得见渠道状态 */
    html += '<div class="up-meta">渠道优先级：Gitee（国内优先） → GitHub Release → jsDelivr → 反代兜底' +
      (up.base() ? '；当前自定义通道置顶' : '') + '</div>';

    return html;
  }

  function renderAboutPage() {
    const html = pageHead('关于', '野人量化 v' + (YB.update ? YB.update.current().name : '—')) +
      card('这个工具做了什么', null, '' +
        '<div style="font-size:12.5px;line-height:1.8;color:var(--text-2)">' +
        '把《全能野人交易方法完整总结》里的规则量化为可计算指标：' +
        '情绪周期（7 项加权）、涨停池评分（6 维）、月线资金流、九类买点的可判定子集，' +
        '以及仓位与止损的硬约束。' +
        '<br><br>所有指标都是规则化归纳，不是原文照录。' +
        '</div>', { tight: true }) +
      card('数据来源', null, '' +
        menuRow({ label: '腾讯行情', desc: 'qt.gtimg.cn / proxy.finance.qq.com', value: '主源' }) +
        menuRow({ label: '东方财富', desc: 'push2ex / push2his', value: '涨停池' }) +
        menuRow({ label: '新浪财经', desc: 'hq.sinajs.cn', value: '备用' }), { tight: true }) +
      card('免责声明', null, '' +
        '<div class="notice" style="border-color:transparent;background:color-mix(in srgb,var(--warn) 9%,transparent)">' +
        '本工具不构成任何投资建议。超短不适合大多数人——这一点原作者本人反复强调。' +
        '<br><br>一年 250 个交易日，绝大多数是无效交易；能在 90% 的无效时间里不亏不赚，已经是高手。' +
        '<br><br>股市有风险，入市需谨慎。</div>', { tight: true });

    return html;
  }

  /* ---------------- Toast ---------------- */
  let toastTimer = null;
  function toast(msg) {
    let t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  YB.ui = {
    ICON, card, toast, money, pageHead, menuRow,
    renderMarket, renderPicks, renderPortfolio, renderRisk, renderKline,
    renderSector, renderLadderPage, excludedRestHtml,
    renderSettings, renderSettingsSub, renderDataPage
  };
})(window.YB);
