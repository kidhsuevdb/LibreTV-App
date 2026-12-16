// UI相关函数
function toggleSettings(e) {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    // 阻止事件冒泡，防止触发document的点击事件
    e && e.stopPropagation();
    const panel = document.getElementById('settingsPanel');
    panel.classList.toggle('show');
}

// 改进的Toast显示函数 - 支持队列显示多个Toast
const toastQueue = [];
let isShowingToast = false;

function showToast(message, type = 'error') {
    // 首先确保toast元素存在
    let toast = document.getElementById('toast');
    let toastMessage = document.getElementById('toastMessage');
    
    // 如果toast元素不存在，创建它
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toast';
        toast.className = 'fixed top-4 left-1/2 -translate-x-1/2 px-6 py-3 rounded-lg shadow-lg transform transition-all duration-300 z-50 opacity-0';
        
        toastMessage = document.createElement('p');
        toastMessage.id = 'toastMessage';
        toast.appendChild(toastMessage);
        
        document.body.appendChild(toast);
    }
    
    // 将新的toast添加到队列
    toastQueue.push({ message, type });
    
    // 如果当前没有显示中的toast，则开始显示
    if (!isShowingToast) {
        showNextToast();
    }
}

function showNextToast() {
    if (toastQueue.length === 0) {
        isShowingToast = false;
        return;
    }
    
    isShowingToast = true;
    const { message, type } = toastQueue.shift();
    
    const toast = document.getElementById('toast');
    const toastMessage = document.getElementById('toastMessage');
    
    const bgColors = {
        'error': 'bg-red-500',
        'success': 'bg-green-500',
        'info': 'bg-blue-500',
        'warning': 'bg-yellow-500'
    };
    
    const bgColor = bgColors[type] || bgColors.error;
    toast.className = `fixed top-4 left-1/2 -translate-x-1/2 px-6 py-3 rounded-lg shadow-lg transform transition-all duration-300 ${bgColor} text-white z-50`;
    toastMessage.textContent = message;
    
    // 显示提示
    toast.style.opacity = '1';
    toast.style.transform = 'translateX(-50%) translateY(0)';
    
    // 3秒后自动隐藏
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(-100%)';
        
        // 等待动画完成后显示下一个toast
        setTimeout(() => {
            showNextToast();
        }, 300);
    }, 3000);
}

// 添加显示/隐藏 loading 的函数
let loadingTimeoutId = null;

function showLoading(message = '加载中...') {
    // 清除任何现有的超时
    if (loadingTimeoutId) {
        clearTimeout(loadingTimeoutId);
    }
    
    const loading = document.getElementById('loading');
    const messageEl = loading.querySelector('p');
    messageEl.textContent = message;
    loading.style.display = 'flex';
    
    // 设置30秒后自动关闭loading，防止无限loading
    loadingTimeoutId = setTimeout(() => {
        hideLoading();
        showToast('操作超时，请稍后重试', 'warning');
    }, 30000);
}

function hideLoading() {
    // 清除超时
    if (loadingTimeoutId) {
        clearTimeout(loadingTimeoutId);
        loadingTimeoutId = null;
    }
    
    const loading = document.getElementById('loading');
    loading.style.display = 'none';
}

function updateSiteStatus(isAvailable) {
    const statusEl = document.getElementById('siteStatus');
    if (isAvailable) {
        statusEl.innerHTML = '<span class="text-green-500">●</span> 可用';
    } else {
        statusEl.innerHTML = '<span class="text-red-500">●</span> 不可用';
    }
}

function closeModal() {
    document.getElementById('modal').classList.add('hidden');
    // 清除 iframe 内容
    document.getElementById('modalContent').innerHTML = '';
    try { if (window.__tvDetailClear) window.__tvDetailClear(); } catch (e) {}
}

// 获取搜索历史的增强版本 - 支持新旧格式
function getSearchHistory() {
    try {
        const data = localStorage.getItem(SEARCH_HISTORY_KEY);
        if (!data) return [];
        
        const parsed = JSON.parse(data);
        
        // 检查是否是数组
        if (!Array.isArray(parsed)) return [];
        
        // 支持旧格式（字符串数组）和新格式（对象数组）
        return parsed.map(item => {
            if (typeof item === 'string') {
                return { text: item, timestamp: 0 };
            }
            return item;
        }).filter(item => item && item.text);
    } catch (e) {
        console.error('获取搜索历史出错:', e);
        return [];
    }
}

// 保存搜索历史的增强版本 - 添加时间戳和最大数量限制，现在缓存2个月
function saveSearchHistory(query) {
    if (!query || !query.trim()) return;
    
    // 清理输入，防止XSS
    query = query.trim().substring(0, 50).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    
    let history = getSearchHistory();
    
    // 获取当前时间
    const now = Date.now();
    
    // 过滤掉超过2个月的记录（约60天，60*24*60*60*1000 = 5184000000毫秒）
    history = history.filter(item => 
        typeof item === 'object' && item.timestamp && (now - item.timestamp < 5184000000)
    );
    
    // 删除已存在的相同项
    history = history.filter(item => 
        typeof item === 'object' ? item.text !== query : item !== query
    );
    
    // 新项添加到开头，包含时间戳
    history.unshift({
        text: query,
        timestamp: now
    });
    
    // 限制历史记录数量
    if (history.length > MAX_HISTORY_ITEMS) {
        history = history.slice(0, MAX_HISTORY_ITEMS);
    }
    
    try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
    } catch (e) {
        console.error('保存搜索历史失败:', e);
        // 如果存储失败（可能是localStorage已满），尝试清理旧数据
        try {
            localStorage.removeItem(SEARCH_HISTORY_KEY);
            localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(0, 3)));
        } catch (e2) {
            console.error('再次保存搜索历史失败:', e2);
        }
    }
    
    renderSearchHistory();
}

// 渲染最近搜索历史的增强版本
function renderSearchHistory() {
    const historyContainer = document.getElementById('recentSearches');
    if (!historyContainer) return;
    
    const history = getSearchHistory();
    
    if (history.length === 0) {
        historyContainer.innerHTML = '';
        return;
    }
    
    // 创建一个包含标题和清除按钮的行
    historyContainer.innerHTML = `
        <div class="flex justify-between items-center w-full mb-2">
            <div class="text-gray-500">最近搜索:</div>
            <button id="clearHistoryBtn" class="text-gray-500 hover:text-white transition-colors" 
                    onclick="clearSearchHistory()" aria-label="清除搜索历史">
                清除搜索历史
            </button>
        </div>
    `;
    
    history.forEach(item => {
        const tag = document.createElement('button');
        tag.className = 'search-tag';
        tag.textContent = item.text;
        
        // 添加时间提示（如果有时间戳）
        if (item.timestamp) {
            const date = new Date(item.timestamp);
            tag.title = `搜索于: ${date.toLocaleString()}`;
        }
        
        tag.onclick = function() {
            document.getElementById('searchInput').value = item.text;
            search();
        };
        historyContainer.appendChild(tag);
    });
}

// 增加清除搜索历史功能
function clearSearchHistory() {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    try {
        localStorage.removeItem(SEARCH_HISTORY_KEY);
        renderSearchHistory();
        showToast('搜索历史已清除', 'success');
    } catch (e) {
        console.error('清除搜索历史失败:', e);
        showToast('清除搜索历史失败:', 'error');
    }
}

// 历史面板相关函数
function toggleHistory(e) {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    if (e) e.stopPropagation();
    
    const panel = document.getElementById('historyPanel');
    if (panel) {
        panel.classList.toggle('show');
        
        // 如果打开了历史记录面板，则加载历史数据
        if (panel.classList.contains('show')) {
            loadViewingHistory();
        }
        
        // 如果设置面板是打开的，则关闭它
        const settingsPanel = document.getElementById('settingsPanel');
        if (settingsPanel && settingsPanel.classList.contains('show')) {
            settingsPanel.classList.remove('show');
        }
    }
}

// 格式化时间戳为友好的日期时间格式
function formatTimestamp(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now - date;
    
    // 小于1小时，显示"X分钟前"
    if (diff < 3600000) {
        const minutes = Math.floor(diff / 60000);
        return minutes <= 0 ? '刚刚' : `${minutes}分钟前`;
    }
    
    // 小于24小时，显示"X小时前"
    if (diff < 86400000) {
        const hours = Math.floor(diff / 3600000);
        return `${hours}小时前`;
    }
    
    // 小于7天，显示"X天前"
    if (diff < 604800000) {
        const days = Math.floor(diff / 86400000);
        return `${days}天前`;
    }
    
    // 其他情况，显示完整日期
    const year = date.getFullYear();
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    const hour = date.getHours().toString().padStart(2, '0');
    const minute = date.getMinutes().toString().padStart(2, '0');
    
    return `${year}-${month}-${day} ${hour}:${minute}`;
}

// 获取观看历史记录（3.4.2 起统一走 LVHist，老版本字段仍能读）
function getViewingHistory() {
    if (window.LVHist) return window.LVHist.read();
    try {
        const data = localStorage.getItem('viewingHistory');
        return data ? JSON.parse(data) : [];
    } catch (e) {
        console.error('获取观看历史失败:', e);
        return [];
    }
}

/* ================= 历史页：按片聚合 + 多选删除（3.4.3） ================= */
var lvSelectMode = false;
var lvSelected = {};
var lvDoneOpen = false;
var lvUndoRecords = null;
var lvUndoTimer = null;
var lvSkipClick = false;
var lvLongPressTimer = null;

function lvHistGroups() {
    return window.LVHist ? window.LVHist.groups() : [];
}

/* 一行 HTML */
function lvHistRow(g) {
    const H = window.LVHist;
    const esc = lvEsc;
    const main = g.main || {};
    const t = g.target || { index: 0, position: 0, finished: false, fromNext: false };
    const multi = main.episodes && main.episodes.length > 1;
    const epText = multi ? '第' + (t.index + 1) + '集' : '';
    const pos = Number(main.playbackPosition) || 0;
    const dur = Number(main.duration) || 0;
    const fmt = (H && H.fmt) ? H.fmt : formatPlaybackTime;

    let meta = [];
    if (epText) meta.push(epText);
    meta.push(esc(g.sourceName || '未知来源'));
    if (g.multiSource) meta.push(g.items.length + ' 个源');

    let progressHtml = '';
    let badge = '';
    if (g.finished) {
        badge = '<span style="margin-left:8px;font-size:11px;color:#8b8b8b;border:1px solid #333;border-radius:4px;padding:0 5px">已看完</span>';
    } else if (t.fromNext) {
        badge = '<span style="margin-left:8px;font-size:11px;color:#63d471;border:1px solid rgba(99,212,113,.4);border-radius:4px;padding:0 5px">接着看</span>';
        progressHtml = '<div class="progress-text" style="color:#63d471;margin-top:4px">上一集看完了，点开从第' + (t.index + 1) + '集开始</div>';
    } else if (pos > 10 && dur > 0) {
        const percent = Math.max(1, Math.min(100, Math.round((pos / dur) * 100)));
        progressHtml = '<div class="history-progress">' +
            '<div class="progress-bar"><div class="progress-filled" style="width:' + percent + '%"></div></div>' +
            '<div class="progress-text">看到 ' + fmt(pos) + ' / ' + fmt(dur) + '</div>' +
            '</div>';
    }

    const cover = g.cover || (window.LVCover ? window.LVCover.coverForTitle(g.title) : '') || '';
    const initial = esc((String(g.title || '?').trim().charAt(0) || '?'));
    const gk = esc(g.key);
    const on = !!lvSelected[g.key];
    const check = lvSelectMode
        ? '<span style="flex:0 0 22px;width:22px;height:22px;border-radius:50%;border:2px solid ' + (on ? '#ff4f9a' : '#4a4a52') + ';background:' + (on ? '#ff4f9a' : 'transparent') + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px;line-height:1">' + (on ? '✓' : '') + '</span>'
        : '';

    return '<div class="history-item cursor-pointer" data-gkey="' + gk + '" onclick="lvOpenHistoryRow(this)" ' +
        'style="display:flex;align-items:center;gap:12px;position:relative;padding:8px 0' + (g.finished ? ';opacity:.55' : '') + '">' +
        check +
        '<div class="history-poster" data-hist-title="' + esc(g.title) + '" ' +
        'style="position:relative;flex:0 0 56px;width:56px;height:84px;border-radius:6px;overflow:hidden;background:#242424">' +
        '<span class="lvf-ph" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#4a4a52;font-weight:700;font-size:20px">' + initial + '</span>' +
        (cover ? '<img src="' + esc(cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1" onerror="this.style.display=\'none\'">' : '') +
        '</div>' +
        '<div class="history-info" style="flex:1 1 auto;min-width:0;padding-right:8px">' +
        '<div class="history-title">' + esc(g.title) + '</div>' +
        '<div class="history-meta">' + meta.join(' · ') + badge + '</div>' +
        progressHtml +
        '<div class="history-time">' + formatTimestamp(g.updatedAt || Date.now()) + '</div>' +
        '</div>' +
        '</div>';
}

function lvEsc(v) {
    return String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 设置页「播放记录」状态：最近一次落库是否成功（排查续看问题用）
function renderSaveStatus() {
    const box = document.getElementById('lvSaveStatus');
    if (!box) return;
    const s = window.LVHist ? window.LVHist.lastStatus() : null;
    if (!s) {
        box.textContent = '还没有记录';
        return;
    }
    const H = window.LVHist;
    const when = formatTimestamp(s.at || Date.now());
    const pos = H ? H.fmt(s.pos) : '';
    const total = s.total ? ' / ' + H.fmt(s.total) : '';
    box.innerHTML = '<span style="color:' + (s.ok ? '#63d471' : '#ff6b6b') + '">' +
        (s.ok ? '已保存' : '保存失败') + '</span> · ' + lvEsc(s.title || '') +
        ' 第' + ((s.ep || 0) + 1) + '集 · ' + pos + total +
        '<span style="color:#555"> · ' + when + '</span>';
}

/* 顶部工具条（管理 / 已选 N / 全选 / 删除 / 取消） */
function lvHistToolbar(count) {
    const box = document.getElementById('lvHistBar');
    if (!box) return;
    if (!lvSelectMode) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
    }
    box.style.display = 'flex';
    box.innerHTML =
        '<span style="flex:1 1 auto;font-size:13px;color:#ddd">已选 ' + count + ' 项</span>' +
        '<button onclick="lvHistSelectAll()" style="background:#2a2a30;border:1px solid #3a3a40;color:#ddd;border-radius:8px;font-size:12px;padding:6px 12px">全选</button>' +
        '<button onclick="lvHistDeleteSelected()" style="background:#ff4f9a;border:0;color:#fff;border-radius:8px;font-size:12px;padding:6px 12px;margin-left:8px">删除</button>' +
        '<button onclick="lvHistExitSelect()" style="background:transparent;border:1px solid #3a3a40;color:#aaa;border-radius:8px;font-size:12px;padding:6px 12px;margin-left:8px">取消</button>';
}

/* 加载观看历史并渲染（按片聚合；手机长按/电视「管理」进多选） */
function loadViewingHistory() {
    const historyList = document.getElementById('historyList');
    if (!historyList) return;

    /* 下载 tab：列表交给 download_ui.js；电视包没有这个对象，永远走观看历史 */
    if (window.lvHistTab === 'downloads' && window.LVDownload) {
        const btnManage = document.getElementById('lvHistManage');
        const btnClear = document.getElementById('lvHistClear');
        if (btnManage) btnManage.style.display = 'none';
        if (btnClear) btnClear.style.display = 'none';
        window.LVDownload.renderLibrary(historyList);
        return;
    }

    const gs = lvHistGroups();
    const btnManage = document.getElementById('lvHistManage');
    const btnClear = document.getElementById('lvHistClear');

    if (!gs.length) {
        historyList.innerHTML = '<div class="text-center text-gray-500 py-8">暂无观看记录' +
            '<div style="font-size:12px;color:#555;margin-top:6px">看过的片会出现在这里，点一下就接着上次</div></div>';
        if (btnManage) btnManage.style.display = 'none';
        if (btnClear) btnClear.style.display = 'none';
        lvSelectMode = false;
        lvSelected = {};
        lvHistToolbar(0);
        return;
    }
    if (btnManage) {
        btnManage.style.display = '';
        btnManage.textContent = lvSelectMode ? '完成' : '管理';
    }
    if (btnClear) btnClear.style.display = lvSelectMode ? 'none' : '';

    const active = gs.filter((g) => !g.finished);
    const done = gs.filter((g) => g.finished);
    const parts = [];

    if (active.length) {
        parts.push('<div style="font-size:12px;color:#666;padding:2px 0 6px">看了一半 · ' + active.length + ' 部</div>');
        parts.push(active.map(lvHistRow).join(''));
    }
    if (done.length) {
        parts.push('<div onclick="lvHistToggleDone()" class="cursor-pointer" style="display:flex;align-items:center;gap:6px;padding:14px 2px 8px;font-size:12px;color:#777">' +
            '<span>已看完 · ' + done.length + ' 部</span><span style="font-size:11px">' + (lvDoneOpen ? '▴' : '▾') + '</span></div>');
        if (lvDoneOpen) parts.push(done.map(lvHistRow).join(''));
    }
    historyList.innerHTML = parts.join('');

    if (gs.length > 4) historyList.classList.add('pb-4');
    lvHistToolbar(Object.keys(lvSelected).length);

    // 没有封面的旧记录：按片名补一次，补到就换图并写回
    if (window.LVCover) {
        gs.forEach(function (g) {
            if (!g.title || g.cover) return;
            window.LVCover.backfill(g.title, function (url) {
                if (!url) return;
                window.LVCover.saveHistoryCover(g.title, url);
                const boxes = historyList.querySelectorAll('.history-poster');
                for (let i = 0; i < boxes.length; i++) {
                    if (boxes[i].getAttribute('data-hist-title') !== g.title) continue;
                    const img = boxes[i].querySelector('img');
                    if (img) {
                        img.setAttribute('data-cover', url);
                        img.setAttribute('src', url);
                        img.style.display = '';
                    }
                }
            });
        });
    }
}

function lvHistToggleDone() {
    lvDoneOpen = !lvDoneOpen;
    loadViewingHistory();
}

/* 点一行：多选时勾选；已看完从头重看；其余续播 */
function lvOpenHistoryRow(el) {
    if (!el || lvSkipClick) return;
    const gk = el.getAttribute('data-gkey') || '';
    if (!gk || !window.LVHist) return;
    if (lvSelectMode) {
        if (lvSelected[gk]) delete lvSelected[gk];
        else lvSelected[gk] = true;
        loadViewingHistory();
        return;
    }
    const g = window.LVHist.findGroup(gk);
    window.LVHist.openGroup(gk, !!(g && g.finished));
}

function lvHistEnterSelect(gkey) {
    lvSelectMode = true;
    lvSelected = {};
    if (gkey) lvSelected[gkey] = true;
    lvSkipClick = true;
    setTimeout(function () { lvSkipClick = false; }, 600);
    loadViewingHistory();
}

function lvHistExitSelect() {
    lvSelectMode = false;
    lvSelected = {};
    loadViewingHistory();
}

function lvHistManage() {
    if (lvSelectMode) lvHistExitSelect();
    else lvHistEnterSelect('');
}

function lvHistSelectAll() {
    const gs = lvHistGroups();
    const all = gs.every((g) => lvSelected[g.key]);
    lvSelected = {};
    if (!all) gs.forEach((g) => { lvSelected[g.key] = true; });
    loadViewingHistory();
}

function lvHistDeleteSelected() {
    const keys = Object.keys(lvSelected);
    if (!keys.length || !window.LVHist) return;
    let removed = [];
    keys.forEach(function (k) { removed = removed.concat(window.LVHist.removeGroup(k)); });
    lvSelectMode = false;
    lvSelected = {};
    loadViewingHistory();
    lvHistShowUndo(removed);
}

/* 5 秒撤销条 */
function lvHistShowUndo(records) {
    const bar = document.getElementById('lvUndoBar');
    if (!bar || !records || !records.length) return;
    lvUndoRecords = records;
    clearTimeout(lvUndoTimer);
    bar.style.display = 'flex';
    bar.innerHTML = '<span style="flex:1 1 auto;font-size:13px;color:#ddd">已删除 ' + records.length + ' 条记录</span>' +
        '<button onclick="lvHistUndo()" style="background:#ff4f9a;border:0;color:#fff;border-radius:8px;font-size:12px;padding:6px 14px">撤销</button>';
    lvUndoTimer = setTimeout(function () {
        bar.style.display = 'none';
        lvUndoRecords = null;
    }, 5000);
}

function lvHistUndo() {
    if (lvUndoRecords && window.LVHist) window.LVHist.restore(lvUndoRecords);
    lvUndoRecords = null;
    clearTimeout(lvUndoTimer);
    const bar = document.getElementById('lvUndoBar');
    if (bar) bar.style.display = 'none';
    loadViewingHistory();
    showToast('已撤销', 'success');
}

/* 手机：长按一行进多选（500ms） */
(function () {
    function rowOf(e) {
        let el = e.target;
        while (el && el !== document.body) {
            if (el.classList && el.classList.contains('history-item')) return el;
            el = el.parentNode;
        }
        return null;
    }
    document.addEventListener('touchstart', function (e) {
        if (lvSelectMode) return;
        const row = rowOf(e);
        if (!row) return;
        const gk = row.getAttribute('data-gkey');
        clearTimeout(lvLongPressTimer);
        lvLongPressTimer = setTimeout(function () { lvHistEnterSelect(gk); }, 500);
    }, { passive: true });
    function clear() { clearTimeout(lvLongPressTimer); }
    document.addEventListener('touchend', clear);
    document.addEventListener('touchmove', clear);
    document.addEventListener('touchcancel', clear);
})();

/* 电视返回键：多选时先退多选（tv_nav 会调） */
window.lvHistoryBack = function () {
    if (lvSelectMode) {
        lvHistExitSelect();
        return true;
    }
    return false;
};

// 格式化播放时间为 mm:ss 格式
function formatPlaybackTime(seconds) {
    if (!seconds || isNaN(seconds)) return '00:00';
    
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    
    return `${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
}

// 删除单个历史记录项
function deleteHistoryItem(encodedUrl) {
    try {
        // 解码URL
        const url = decodeURIComponent(encodedUrl);
        
        // 获取当前历史记录
        const history = getViewingHistory();
        
        // 过滤掉要删除的项
        const newHistory = history.filter(item => item.url !== url);
        
        // 保存回localStorage
        localStorage.setItem('viewingHistory', JSON.stringify(newHistory));
        
        // 重新加载历史记录显示
        loadViewingHistory();
        
        // 显示成功提示
        showToast('已删除该记录', 'success');
    } catch (e) {
        console.error('删除历史记录项失败:', e);
        showToast('删除记录失败', 'error');
    }
}

// 3.4.2：首页「继续看」和历史页共用这一个入口（实现在 resume_core.js）
window.lvOpenResume = function (key) {
    return window.LVHist ? window.LVHist.open(key) : false;
};

// 兼容：老代码/老链接可能还在按 (url, title, index, pos) 调用
function playFromHistory(url, title, episodeIndex, playbackPosition) {
    const H = window.LVHist;
    if (H && title) {
        const rec = H.find(H.keyOf(title, ''));
        if (rec && window.lvOpenResume(H.keyOf(rec.title, rec.sourceName))) return;
        const recs = H.read();
        for (let i = 0; i < recs.length; i++) {
            if (recs[i].title === title && window.lvOpenResume(H.keyOf(recs[i].title, recs[i].sourceName))) return;
        }
    }
    if (!url) return;
    let picParam = '';
    try {
        const pic = window.LVCover ? window.LVCover.coverForTitle(title) : '';
        picParam = pic ? `&pic=${encodeURIComponent(pic)}` : '';
        const positionParam = playbackPosition > 10 ? `&position=${Math.floor(playbackPosition)}` : '';
        if (url.indexOf('player.html?') === 0) {
            const u = new URL(url, window.location.href);
            u.searchParams.set('index', String(episodeIndex || 0));
            if (playbackPosition > 10) u.searchParams.set('position', String(Math.floor(playbackPosition)));
            u.searchParams.set('auto', '0');
            showVideoPlayer(u.pathname.replace(/^\//, '') + u.search);
        } else {
            showVideoPlayer(`player.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}&index=${episodeIndex || 0}${positionParam}${picParam}&auto=0`);
        }
    } catch (e) {
        console.error('从历史记录播放失败:', e);
    }
}

// 添加/更新观看记录：合并交给 LVHist（进度只升不降、地址只补不覆盖）
function addToViewingHistory(videoInfo) {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    if (!videoInfo || !videoInfo.title) return;
    try {
        if (window.LVHist) {
            window.LVHist.push(videoInfo);
            return;
        }
        const history = getViewingHistory();
        const idx = history.findIndex(item => item.title === videoInfo.title);
        if (idx !== -1) {
            history[idx].episodeIndex = typeof videoInfo.episodeIndex === 'number' ? videoInfo.episodeIndex : history[idx].episodeIndex;
            history[idx].updatedAt = Date.now();
            if (videoInfo.directVideoUrl) history[idx].directVideoUrl = videoInfo.directVideoUrl;
            if (videoInfo.playerUrl) history[idx].playerUrl = videoInfo.playerUrl;
            if (!history[idx].cover && videoInfo.cover) history[idx].cover = videoInfo.cover;
            history.unshift(history.splice(idx, 1)[0]);
        } else {
            history.unshift({ ...videoInfo, updatedAt: Date.now(), episodes: videoInfo.episodes || [] });
        }
        localStorage.setItem('viewingHistory', JSON.stringify(history.slice(0, 50)));
    } catch (e) {
        console.error('保存观看历史失败:', e);
    }
}

// 清空观看历史
function clearViewingHistory() {
    try {
        if (window.LVHist) window.LVHist.writeList([]);
        else localStorage.removeItem('viewingHistory');
        lvSelectMode = false;
        lvSelected = {};
        loadViewingHistory();
        showToast('观看历史已清空', 'success');
    } catch (e) {
        console.error('清除观看历史失败:', e);
        showToast('清除观看历史失败', 'error');
    }
}

// 更新toggleSettings函数以处理历史面板互动
const originalToggleSettings = toggleSettings;
toggleSettings = function(e) {
    if (e) e.stopPropagation();
    
    // 原始设置面板切换逻辑
    originalToggleSettings(e);
    
    // 如果历史记录面板是打开的，则关闭它
    const historyPanel = document.getElementById('historyPanel');
    if (historyPanel && historyPanel.classList.contains('show')) {
        historyPanel.classList.remove('show');
    }
};

// 点击外部关闭历史面板
document.addEventListener('DOMContentLoaded', function() {
    document.addEventListener('click', function(e) {
        const historyPanel = document.getElementById('historyPanel');
        const historyButton = document.querySelector('button[onclick="toggleHistory(event)"]');
        
        if (historyPanel && historyButton && 
            !historyPanel.contains(e.target) && 
            !historyButton.contains(e.target) && 
            historyPanel.classList.contains('show')) {
            historyPanel.classList.remove('show');
        }
    });
});

// --- Page State Preservation ---
const HOME_PAGE_STATE_KEY = 'homePageState';
const FILTER_PAGE_STATE_KEY = 'filterPageState';

function getCurrentPageId() {
    const activeNavItem = document.querySelector('#bottomNav .nav-item.active');
    return activeNavItem ? activeNavItem.dataset.page : null;
}

// 首页现在有 8 个板块，封面会被替换成 base64 data URL；
// 直接整段 innerHTML 存进 sessionStorage 会超过配额并抛异常，导致导航被中断。
function slimHTMLForState(root) {
    if (!root) return '';
    try {
        const clone = root.cloneNode(true);
        const imgs = clone.querySelectorAll ? clone.querySelectorAll('img') : [];
        for (let i = 0; i < imgs.length; i++) {
            const img = imgs[i];
            const dataCover = img.getAttribute('data-cover');
            const src = img.getAttribute('src') || '';
            if (dataCover) img.setAttribute('src', dataCover);
            else if (src.indexOf('data:') === 0) img.removeAttribute('src');
        }
        return clone.innerHTML;
    } catch (e) {
        return String(root.innerHTML || '').replace(/src="data:[^"]*"/g, 'src=""');
    }
}

function saveSessionState(key, state) {
    try {
        sessionStorage.setItem(key, JSON.stringify(state));
        return true;
    } catch (e) {
        console.warn('sessionStorage 保存失败，降级为精简状态:', key, e && e.name);
        try {
            sessionStorage.setItem(key, JSON.stringify({
                scrollTop: state.scrollTop,
                viewMode: state.viewMode || 'main'
            }));
        } catch (e2) {
            try { sessionStorage.removeItem(key); } catch (e3) {}
        }
        return false;
    }
}

function saveHomePageState() {
    // This function is called when the logical current tab is 'home'.
    // It needs to determine if the main home page or the category view is active.
    const categoryViewPage = document.getElementById('page-category-view');
    const pageHome = document.getElementById('page-home'); // Still useful for main home content

    let state = {
        scrollTop: window.pageYOffset, // General scroll position
        viewMode: 'main', // 'main' or 'category'
    };

    // const categoryViewPage = document.getElementById('page-category-view'); // Already declared at the top of the function
    if (categoryViewPage && !categoryViewPage.classList.contains('hidden')) {
        state.viewMode = 'category';
        state.categoryViewTag = window.currentCategoryViewTag || null;
        state.categoryViewType = window.currentCategoryViewType || null;
        state.categorySourceConfig = window.currentCategorySourceConfig || null;
        state.categoryPageStart = window.currentCategoryPageStart || 0;
        const categoryGrid = document.getElementById('category-items-grid');
        state.categoryGridHTML = slimHTMLForState(categoryGrid);
        state.categoryTitle = document.getElementById('category-view-title') ? document.getElementById('category-view-title').textContent : '';
        // scrollTop is already window.pageYOffset, which applies to category view too
    } else {
        state.viewMode = 'main';
        const recommendationsContainer = document.getElementById('douban-recommendations-container');
        state.homePageHTML = slimHTMLForState(recommendationsContainer);
        state.homePageCurrentTagIndex = window.homePageCurrentTagIndex || 0;
        state.homePageActiveTags = window.homePageActiveTags || []; // Ensure this is populated in douban_logic.js
        state.noMoreHomePageTags = window.noMoreHomePageTags || false;
    }
    console.log('Saving Home Page State:', state.viewMode, 'html:', (state.homePageHTML || state.categoryGridHTML || '').length);
    saveSessionState(HOME_PAGE_STATE_KEY, state);
}

function restoreHomePageState() {
    const savedStateRaw = sessionStorage.getItem(HOME_PAGE_STATE_KEY);
    if (!savedStateRaw) {
        // No saved state, means we want a fresh main home page view.
        return { scrollHandled: false, isCategoryView: false, forceMainView: true };
    }

    let result = { scrollHandled: false, isCategoryView: false, forceMainView: false };
    try {
        const state = JSON.parse(savedStateRaw);
        console.log('Restoring Home Page State:', state);

        if (state.viewMode === 'category') {
            result.isCategoryView = true; // Mark that we are attempting to restore to category view
            const categoryViewPage = document.getElementById('page-category-view');

            if (typeof navigateToCategoryView === 'function' && state.categoryViewTag && state.categorySourceConfig) {
                // No need to hide categoryViewPage here, navigateToTab will manage overall page visibility.
                // navigateToCategoryView itself also manages visibility.


                // Restore globals before calling navigateToCategoryView or its parts
                window.currentCategoryViewTag = state.categoryViewTag;
                window.currentCategoryViewType = state.categoryViewType;
                window.currentCategorySourceConfig = state.categorySourceConfig;
                window.currentCategoryPageStart = state.categoryPageStart;
                // Restore noMoreCategoryItems and isLoadingCategoryItems from saved state if available, otherwise reset
                window.noMoreCategoryItems = state.noMoreCategoryItems !== undefined ? state.noMoreCategoryItems : false;
                window.isLoadingCategoryItems = false; // Always reset loading flag

                // Ensure page-home is hidden and page-category-view is shown
                const pageHome = document.getElementById('page-home');
                if (pageHome) pageHome.classList.add('hidden');
                if (categoryViewPage) categoryViewPage.classList.remove('hidden');
                
                const titleEl = document.getElementById('category-view-title');
                if (titleEl && state.categoryTitle) titleEl.textContent = state.categoryTitle;
                
                const gridEl = document.getElementById('category-items-grid');
                if (gridEl && state.categoryGridHTML) {
                    gridEl.innerHTML = state.categoryGridHTML;
                } else if (gridEl) {
                    gridEl.innerHTML = ''; // Clear if no HTML
                }
                
                // Ensure the correct "previousTab" is set for the back button on category view
                sessionStorage.setItem('previousTab', 'home');
                
                // Update active nav item to 'home'
                document.querySelectorAll('#bottomNav .nav-item').forEach(item => {
                    item.classList.remove('active');
                    if (item.dataset.page === 'home') {
                        item.classList.add('active');
                    }
                });
                sessionStorage.setItem('activeTab', 'home');


            } else {
                console.warn('State incomplete for category view restoration. Tag or SourceConfig missing.');
                 // Fallback to main home view if category restoration fails
                const pageHome = document.getElementById('page-home');
                if (pageHome) pageHome.classList.remove('hidden'); // Show home
                if (categoryViewPage) categoryViewPage.classList.add('hidden'); // Hide category
                if (typeof initHomePageDoubanContent === 'function') { // Re-init main home
                    initHomePageDoubanContent();
                }
                result.isCategoryView = false; // Failed to restore category view
                return result; // scrollHandled is still false
            }
        } else { // viewMode === 'main'
            result.isCategoryView = false;
            // Ensure page-home is shown and page-category-view is hidden
            const pageHome = document.getElementById('page-home');
            const categoryViewPage = document.getElementById('page-category-view');
            if (pageHome) pageHome.classList.remove('hidden');
            if (categoryViewPage) categoryViewPage.classList.add('hidden');

            const recommendationsContainer = document.getElementById('douban-recommendations-container');
            if (recommendationsContainer && state.homePageHTML) {
                recommendationsContainer.innerHTML = state.homePageHTML;
                window.homePageCurrentTagIndex = state.homePageCurrentTagIndex;
                window.homePageActiveTags = state.homePageActiveTags;
                window.noMoreHomePageTags = state.noMoreHomePageTags;
                window.isLoadingHomePageItems = false;
                if (typeof rebindHomeSectionButtons === 'function') rebindHomeSectionButtons();

                // Restore spinner if it was there and not "no more"
                let bottomSpinner = document.getElementById('home-page-bottom-spinner');
                if (state.homePageHTML.includes('home-page-bottom-spinner') && !state.noMoreHomePageTags) {
                    if (!bottomSpinner && recommendationsContainer) {
                         bottomSpinner = document.createElement('div');
                         bottomSpinner.id = 'home-page-bottom-spinner';
                         bottomSpinner.className = 'col-span-full text-center py-4';
                         recommendationsContainer.appendChild(bottomSpinner);
                    }
                    if (bottomSpinner) {
                        bottomSpinner.innerHTML = '<p class="text-gray-400">正在加载更多推荐...</p>';
                        bottomSpinner.style.display = 'block';
                    }
                } else if (bottomSpinner && state.noMoreHomePageTags) {
                     bottomSpinner.innerHTML = '<p class="text-gray-500">已加载全部推荐内容</p>';
                } else if (bottomSpinner) {
                    bottomSpinner.style.display = 'none';
                }

            } else {
                 if (typeof initHomePageDoubanContent === 'function') {
                    initHomePageDoubanContent(); // Fallback to re-init if HTML is missing
                }
            }
        }
        
        if (typeof state.scrollTop === 'number') {
            window.scrollTo(0, state.scrollTop);
            result.scrollHandled = true;
        }
    } catch (e) {
        console.error('Error restoring home page state:', e);
        sessionStorage.removeItem(HOME_PAGE_STATE_KEY); // Clear corrupted state
        result.scrollHandled = false; // Ensure flags are false on error
        result.isCategoryView = false;
    }
    return result;
}

function saveFilterPageState() {
    const pageFilter = document.getElementById('page-filter');
    if (!pageFilter || pageFilter.classList.contains('hidden')) return;

    const useOnlyOldApi = localStorage.getItem('doubanApiMode') === 'false';
    let stateToSave;

    if (useOnlyOldApi) {
        if (typeof window.currentOldApiFilters === 'undefined') {
            console.warn('currentOldApiFilters not found, cannot save old API filter state.');
            return;
        }
        stateToSave = {
            scrollTop: window.pageYOffset,
            filters: JSON.parse(JSON.stringify(window.currentOldApiFilters)),
            resultsHTML: slimHTMLForState(document.getElementById('douban-filter-items-grid')),
            resultsCount: document.getElementById('doubanFilterResultsCount') ? document.getElementById('doubanFilterResultsCount').textContent : '0',
            noMoreItems: window.noMoreSearchPageFilterItems || false,
            mode: 'oldApi' // Indicate this state is for old API mode
        };
        console.log('Saving Old API Filter Page State:', stateToSave);
    } else {
        if (typeof window.currentSearchPageFilters === 'undefined') {
            console.warn('currentSearchPageFilters not found, cannot save new API filter state.');
            return;
        }
        stateToSave = {
            scrollTop: window.pageYOffset,
            filters: JSON.parse(JSON.stringify(window.currentSearchPageFilters)),
            resultsHTML: slimHTMLForState(document.getElementById('douban-filter-items-grid')),
            resultsCount: document.getElementById('doubanFilterResultsCount') ? document.getElementById('doubanFilterResultsCount').textContent : '0',
            noMoreItems: window.noMoreSearchPageFilterItems || false,
            mode: 'newApi' // Indicate this state is for new API mode
        };
        console.log('Saving New API Filter Page State:', stateToSave);
    }
    saveSessionState(FILTER_PAGE_STATE_KEY, stateToSave);
}

function restoreFilterPageState() {
    const savedStateRaw = sessionStorage.getItem(FILTER_PAGE_STATE_KEY);
    if (!savedStateRaw) return false; 

    let scrollHandled = false; 
    try {
        const state = JSON.parse(savedStateRaw);
        console.log('Restoring Filter Page State (mode:', state.mode, '):', state);
        const useOnlyOldApi = localStorage.getItem('doubanApiMode') === 'false';

        // Initialize controls first, which sets defaults.
        // The init function will itself check the API mode.
        if (typeof initDoubanFilterControls === 'function') {
            initDoubanFilterControls('douban-filter-controls-area'); 
        }

        if (useOnlyOldApi && state.mode === 'oldApi') {
            if (typeof window.currentOldApiFilters !== 'undefined' && state.filters) {
                window.currentOldApiFilters = JSON.parse(JSON.stringify(state.filters));
                window.noMoreSearchPageFilterItems = state.noMoreItems || false;
                window.isLoadingSearchPageFilters = false;
                // Re-initialize UI with restored filters to update button active states
                if (typeof initOldApiFilterUIWithMatchedButtons === 'function') {
                    initOldApiFilterUIWithMatchedButtons('douban-filter-controls-area');
                }
            } else {
                console.warn('currentOldApiFilters not available or state.filters missing for old API filter state restoration.');
            }
        } else if (!useOnlyOldApi && state.mode === 'newApi') {
            if (typeof window.currentSearchPageFilters !== 'undefined' && state.filters) {
                window.currentSearchPageFilters = JSON.parse(JSON.stringify(state.filters));
                window.noMoreSearchPageFilterItems = state.noMoreItems || false;
                window.isLoadingSearchPageFilters = false;
                if (typeof updateAllButtonActiveStates === 'function') {
                    updateAllButtonActiveStates();
                }
            } else {
                console.warn('currentSearchPageFilters not available or state.filters missing for new API filter state restoration.');
            }
        } else {
            console.warn('Filter state mode mismatch or unknown mode. API mode is', useOnlyOldApi ? 'old' : 'new', 'but saved state mode is', state.mode);
            // If modes mismatch, don't restore filters, let initDoubanFilterControls set defaults.
            // But still try to restore HTML and scroll if they exist.
        }

        const resultsGrid = document.getElementById('douban-filter-items-grid');
        if (resultsGrid && state.resultsHTML) {
            resultsGrid.innerHTML = state.resultsHTML;
        } else if (resultsGrid) {
            resultsGrid.innerHTML = '<p class="col-span-full text-center text-gray-500 py-8">请选择筛选条件</p>';
        }

        const countEl = document.getElementById('doubanFilterResultsCount');
        if (countEl && state.resultsCount) {
            countEl.textContent = state.resultsCount;
        }
        
        if (typeof state.scrollTop === 'number') {
            window.scrollTo(0, state.scrollTop);
            scrollHandled = true;
        }

    } catch (e) {
        console.error('Error restoring filter page state:', e);
        sessionStorage.removeItem(FILTER_PAGE_STATE_KEY); // Clear corrupted state
        scrollHandled = false;
    }
    return scrollHandled; 
}


function saveCurrentPageState(pageId) {
    if (pageId === 'home') {
        saveHomePageState();
    } else if (pageId === 'filter') {
        saveFilterPageState();
    }
}

// This function will now return an object for home, and a boolean for filter
function restoreNewPageState(pageId) {
    if (pageId === 'home') {
        return restoreHomePageState(); // Returns { scrollHandled: boolean, isCategoryView: boolean }
    } else if (pageId === 'filter') {
        // To keep the structure consistent for how 'restored' is used for 'home',
        // let's make restoreFilterPageState also return an object, though isCategoryView is not applicable.
        const filterScrollHandled = restoreFilterPageState();
        return { scrollHandled: filterScrollHandled, isCategoryView: false };
    }
    return { scrollHandled: false, isCategoryView: false }; // Default for other pages or if no specific restoration
}

// Navigation Tab Switching
function navigateToTab(pageId) {
    const previousPageId = getCurrentPageId(); // Get current page ID before changing anything
    if (previousPageId && previousPageId !== pageId) { // Only save if navigating away
        try {
            saveCurrentPageState(previousPageId);
        } catch (e) {
            console.warn('保存页面状态失败，继续切换:', previousPageId, e);
        }
    }

    // Hide all page content
    document.querySelectorAll('.page-content').forEach(page => {
        page.classList.add('hidden');
    });

    // Show the selected page content (default behavior)
    const targetPage = document.getElementById(`page-${pageId}`);
    if (targetPage) {
        targetPage.classList.remove('hidden');
    }

    // Update active state for nav items (default behavior)
    document.querySelectorAll('#bottomNav .nav-item').forEach(item => {
        item.classList.remove('active');
        if (item.dataset.page === pageId) {
            item.classList.add('active');
        }
    });
    
    sessionStorage.setItem('activeTab', pageId); // Store the new active tab

    let restorationResult = { scrollHandled: false, isCategoryView: false };

    if (pageId === 'home' || pageId === 'filter') {
        restorationResult = restoreNewPageState(pageId);
    }

    // Ensure correct page visibility based on restoration result for home page
    if (pageId === 'home') {
        const pageHome = document.getElementById('page-home');
        const categoryView = document.getElementById('page-category-view');
        if (restorationResult.isCategoryView) {
            if (pageHome) pageHome.classList.add('hidden');
            if (categoryView) categoryView.classList.remove('hidden');
            // Ensure 'home' nav item is active
            document.querySelectorAll('#bottomNav .nav-item').forEach(item => {
                item.classList.remove('active');
                if (item.dataset.page === 'home') item.classList.add('active');
            });
        } else {
            if (pageHome) pageHome.classList.remove('hidden');
            if (categoryView) categoryView.classList.add('hidden');
        }
    }


    // Special handling for certain tabs AFTER state restoration attempt
    if (pageId === 'history') {
        loadViewingHistory(); 
    } else if (pageId === 'settings') {
        renderSaveStatus();
        try { if (window.LVDownload) window.LVDownload.onSettingsShown(); } catch (e) {}
    } else if (pageId === 'filter' && !restorationResult.scrollHandled) { 
        // If filter state wasn't restored (scrollHandled would be false)
        if (typeof initDoubanFilterControls === 'function') {
            initDoubanFilterControls('douban-filter-controls-area'); 
        }
        if (typeof applySearchPageFilters === 'function') {
            applySearchPageFilters(); 
        }
    } else if (pageId === 'home' && !restorationResult.scrollHandled && !restorationResult.isCategoryView) { 
        // If home state wasn't restored AND it wasn't restored to category view, init main home.
        // This case is hit when homePageState was cleared (e.g., by API mode change),
        // so restorationResult.forceMainView should be true.
        const pageHome = document.getElementById('page-home');
        const categoryView = document.getElementById('page-category-view');
        if (pageHome) pageHome.classList.remove('hidden'); // Ensure main home is visible
        if (categoryView) categoryView.classList.add('hidden'); // Ensure category view is hidden

        // Explicitly reset category view globals to prevent accidental re-entry or display of stale category view
        if (typeof window !== 'undefined') {
            window.currentCategoryViewTag = '';
            window.currentCategoryViewType = '';
            window.currentCategorySourceConfig = null;
        }
        
        if (typeof initDouban === 'function') { 
            // Pass the restorationResult which contains forceMainView
            initDouban({ forceMainView: restorationResult.forceMainView }); 
        }
    }
    // For other pages like 'search', 'settings', they re-initialize or don't need complex state.

    if (!restorationResult.scrollHandled) {
        window.scrollTo(0, 0);
    }
}

// Initialize navigation and set up event listeners for nav items
function initializeNavigation() {
    const navItems = document.querySelectorAll('#bottomNav .nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const pageId = item.dataset.page;
            if (pageId === 'home') {
                // If Home button is clicked, always force a reset to the main home view
                sessionStorage.removeItem(HOME_PAGE_STATE_KEY); 
                // Also clear Douban API caches to ensure fresh data if API mode changed elsewhere
                for (let i = 0; i < sessionStorage.length; i++) {
                    const key = sessionStorage.key(i);
                    if (key && key.startsWith('douban_api_cache_')) {
                        sessionStorage.removeItem(key);
                        i--; 
                    }
                }
            }
            navigateToTab(pageId);
        });
    });

    // Restore active tab from sessionStorage or default to 'home'
    const activeTab = sessionStorage.getItem('activeTab') || 'home';
    navigateToTab(activeTab);
}

// Call initializeNavigation when the DOM is ready
document.addEventListener('DOMContentLoaded', initializeNavigation);


// 清除本地存储缓存并刷新页面
function clearLocalStorage() {
    // 确保模态框在页面上只有一个实例
    let modal = document.getElementById('messageBoxModal');
    if (modal) {
        document.body.removeChild(modal);
    }

    // 创建模态框元素
    modal = document.createElement('div');
    modal.id = 'messageBoxModal';
    modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-40';

    modal.innerHTML = `
        <div class="bg-[#191919] rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto relative">
            <button id="closeBoxModal" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xl">&times;</button>
            
            <h3 class="text-xl font-bold text-red-500 mb-4">警告</h3>
            
            <div class="mb-0">
                <div class="text-sm font-medium text-gray-300">确定要清除页面缓存吗？</div>
                <div class="text-sm font-medium text-gray-300 mb-4">此功能会删除你的观看记录、自定义 API 接口和 Cookie，<scan class="text-red-500 font-bold">此操作不可恢复！</scan></div>
                <div class="flex justify-end space-x-2">
                    <button id="confirmBoxModal" class="ml-2 bg-gray-600 hover:bg-gray-700 text-white px-4 py-1 rounded">确定</button>
                    <button id="cancelBoxModal" class="ml-2 bg-pink-600 hover:bg-pink-700 text-white px-4 py-1 rounded">取消</button>
                </div>
            </div>
        </div>`;

    // 添加模态框到页面
    document.body.appendChild(modal);

    // 添加事件监听器 - 关闭按钮
    document.getElementById('closeBoxModal').addEventListener('click', function () {
        document.body.removeChild(modal);
    });

    // 添加事件监听器 - 确定按钮
    document.getElementById('confirmBoxModal').addEventListener('click', function () {
        // 清除所有localStorage数据
        localStorage.clear();
        
        // 清除所有cookie
        const cookies = document.cookie.split(";");
        for (let i = 0; i < cookies.length; i++) {
            const cookie = cookies[i];
            const eqPos = cookie.indexOf("=");
            const name = eqPos > -1 ? cookie.substr(0, eqPos).trim() : cookie.trim();
            document.cookie = name + "=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/";
        }
        
        modal.innerHTML = `
            <div class="bg-[#191919] rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto relative">
                <button id="closeBoxModal" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xl">&times;</button>
                
                <h3 class="text-xl font-bold text-white mb-4">提示</h3>
                
                <div class="mb-4">
                    <div class="text-sm font-medium text-gray-300 mb-4">页面缓存和Cookie已清除，3 秒后自动刷新本页面。</div>
                </div>
            </div>`;
        setTimeout(() => {
            window.location.reload();
        }, 3000);
    });

    // 添加事件监听器 - 取消按钮
    document.getElementById('cancelBoxModal').addEventListener('click', function () {
        document.body.removeChild(modal);
    });

    // 添加事件监听器 - 点击模态框外部关闭
    modal.addEventListener('click', function (e) {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });
}

// 显示配置文件导入页面
function showImportBox(fun) {
    // 确保模态框在页面上只有一个实例
    let modal = document.getElementById('showImportBoxModal');
    if (modal) {
        document.body.removeChild(modal);
    }

    // 创建模态框元素
    modal = document.createElement('div');
    modal.id = 'showImportBoxModal';
    modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-40';

    modal.innerHTML = `
        <div class="bg-[#191919] rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto relative">
            <button id="closeBoxModal" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xl">&times;</button>
            
            <div class="m-4">
                <div id="dropZone" class="w-full py-9 bg-[#111] rounded-2xl border border-gray-300 gap-3 grid border-dashed">
                    <div class="grid gap-1">
                        <svg class="mx-auto" width="40" height="40" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <g id="File">
                                <path id="icon" d="M31.6497 10.6056L32.2476 10.0741L31.6497 10.6056ZM28.6559 7.23757L28.058 7.76907L28.058 7.76907L28.6559 7.23757ZM26.5356 5.29253L26.2079 6.02233L26.2079 6.02233L26.5356 5.29253ZM33.1161 12.5827L32.3683 12.867V12.867L33.1161 12.5827ZM31.8692 33.5355L32.4349 34.1012L31.8692 33.5355ZM24.231 11.4836L25.0157 11.3276L24.231 11.4836ZM26.85 14.1026L26.694 14.8872L26.85 14.1026ZM11.667 20.8667C11.2252 20.8667 10.867 21.2248 10.867 21.6667C10.867 22.1085 11.2252 22.4667 11.667 22.4667V20.8667ZM25.0003 22.4667C25.4422 22.4667 25.8003 22.1085 25.8003 21.6667C25.8003 21.2248 25.4422 20.8667 25.0003 20.8667V22.4667ZM11.667 25.8667C11.2252 25.8667 10.867 26.2248 10.867 26.6667C10.867 27.1085 11.2252 27.4667 11.667 27.4667V25.8667ZM20.0003 27.4667C20.4422 27.4667 20.8003 27.1085 20.8003 26.6667C20.8003 26.2248 20.4422 25.8667 20.0003 25.8667V27.4667ZM23.3337 34.2H16.667V35.8H23.3337V34.2ZM7.46699 25V15H5.86699V25H7.46699ZM32.5337 15.0347V25H34.1337V15.0347H32.5337ZM16.667 5.8H23.6732V4.2H16.667V5.8ZM23.6732 5.8C25.2185 5.8 25.7493 5.81639 26.2079 6.02233L26.8633 4.56274C26.0191 4.18361 25.0759 4.2 23.6732 4.2V5.8ZM29.2539 6.70608C28.322 5.65771 27.7076 4.94187 26.8633 4.56274L26.2079 6.02233C26.6665 6.22826 27.0314 6.6141 28.058 7.76907L29.2539 6.70608ZM34.1337 15.0347C34.1337 13.8411 34.1458 13.0399 33.8638 12.2984L32.3683 12.867C32.5216 13.2702 32.5337 13.7221 32.5337 15.0347H34.1337ZM31.0518 11.1371C31.9238 12.1181 32.215 12.4639 32.3683 12.867L33.8638 12.2984C33.5819 11.5569 33.0406 10.9662 32.2476 10.0741L31.0518 11.1371ZM16.667 34.2C14.2874 34.2 12.5831 34.1983 11.2872 34.0241C10.0144 33.8529 9.25596 33.5287 8.69714 32.9698L7.56577 34.1012C8.47142 35.0069 9.62375 35.4148 11.074 35.6098C12.5013 35.8017 14.3326 35.8 16.667 35.8V34.2ZM5.86699 25C5.86699 27.3344 5.86529 29.1657 6.05718 30.593C6.25217 32.0432 6.66012 33.1956 7.56577 34.1012L8.69714 32.9698C8.13833 32.411 7.81405 31.6526 7.64292 30.3798C7.46869 29.0839 7.46699 27.3796 7.46699 25H5.86699ZM23.3337 35.8C25.6681 35.8 27.4993 35.8017 28.9266 35.6098C30.3769 35.4148 31.5292 35.0069 32.4349 34.1012L31.3035 32.9698C30.7447 33.5287 29.9863 33.8529 28.7134 34.0241C27.4175 34.1983 25.7133 34.2 23.3337 34.2V35.8ZM32.5337 25C32.5337 27.3796 32.532 29.0839 32.3577 30.3798C32.1866 31.6526 31.8623 32.411 31.3035 32.9698L32.4349 34.1012C33.3405 33.1956 33.7485 32.0432 33.9435 30.593C34.1354 29.1657 34.1337 27.3344 34.1337 25H32.5337ZM7.46699 15C7.46699 12.6204 7.46869 10.9161 7.64292 9.62024C7.81405 8.34738 8.13833 7.58897 8.69714 7.03015L7.56577 5.89878C6.66012 6.80443 6.25217 7.95676 6.05718 9.40704C5.86529 10.8343 5.86699 12.6656 5.86699 15H7.46699ZM16.667 4.2C14.3326 4.2 12.5013 4.1983 11.074 4.39019C9.62375 4.58518 8.47142 4.99313 7.56577 5.89878L8.69714 7.03015C9.25596 6.47133 10.0144 6.14706 11.2872 5.97592C12.5831 5.8017 14.2874 5.8 16.667 5.8V4.2ZM23.367 5V10H24.967V5H23.367ZM28.3337 14.9667H33.3337V13.3667H28.3337V14.9667ZM23.367 10C23.367 10.7361 23.3631 11.221 23.4464 11.6397L25.0157 11.3276C24.9709 11.1023 24.967 10.8128 24.967 10H23.367ZM28.3337 13.3667C27.5209 13.3667 27.2313 13.3628 27.0061 13.318L26.694 14.8872C27.1127 14.9705 27.5976 14.9667 28.3337 14.9667V13.3667ZM23.4464 11.6397C23.7726 13.2794 25.0543 14.5611 26.694 14.8872L27.0061 13.318C26.0011 13.1181 25.2156 12.3325 25.0157 11.3276L23.4464 11.6397ZM11.667 22.4667H25.0003V20.8667H11.667V22.4667ZM11.667 27.4667H20.0003V25.8667H11.667V27.4667ZM32.2476 10.0741L29.2539 6.70608L28.058 7.76907L31.0518 11.1371L32.2476 10.0741Z" fill="#DB2777" />
                            </g>
                        </svg>
                    </div>
                    <div class="grid gap-2">
                        <h4 class="text-center text-white-900 text-sm font-medium leading-snug">将配置文件拖到此处，或手动选择文件</h4>
                        <div class="flex items-center justify-center">
                            <label>
                                <input type="file" id="ChooseFile" hidden />
                                <div class="flex w-28 h-9 px-2 flex-col bg-pink-600 rounded-full shadow text-white text-xs font-semibold leading-4 items-center justify-center cursor-pointer focus:outline-none">选择文件</div>
                            </label>
                        </div>
                    </div>
                </div>
            </div>
        </div>`;

    // 添加模态框到页面
    document.body.appendChild(modal);

    // 添加事件监听器 - 关闭按钮
    document.getElementById('closeBoxModal').addEventListener('click', function () {
        document.body.removeChild(modal);
    });

    // 添加事件监听器 - 点击模态框外部关闭
    modal.addEventListener('click', function (e) {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });

    // 添加事件监听器 - 拖拽文件
    const dropZone = document.getElementById('dropZone');
    const fileInput = document.getElementById('ChooseFile');

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('border-blue-500');
    });

    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('border-blue-500');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        fun(e.dataTransfer.files[0]);
    });

    fileInput.addEventListener('change', (e) => {
        fun(fileInput.files[0]);
    });
}
