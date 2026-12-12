// 配置文件导入功能
async function importConfig() {
    // showImportBox is assumed to be global or in ui.js
    if (typeof showImportBox !== 'function') {
        console.error("showImportBox function not found.");
        if (typeof showToast === 'function') showToast('导入功能不可用', 'error');
        return;
    }

    showImportBox(async (file) => {
        try {
            if (!(file.type === 'application/json' || file.name.endsWith('.json'))) throw '文件类型不正确';
            if(file.size > 1024 * 1024 * 10) throw new Error('文件大小超过 10MB'); // Corrected error throwing
            const content = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject('文件读取失败'); // Corrected error throwing
                reader.readAsText(file);
            });
            const config = JSON.parse(content);
            if (config.name !== 'LibreTV-Settings') throw '配置文件格式不正确'; // Corrected error throwing
            
            // sha256 is assumed to be global or in a utility file (e.g., sha256.js)
            if (typeof sha256 !== 'function') {
                console.error("sha256 function not found. Cannot verify config hash.");
                throw "无法验证配置文件哈希"; // Corrected error throwing
            }
            const dataHash = await sha256(JSON.stringify(config.data));
            if (dataHash !== config.hash) throw '配置文件哈希值不匹配'; // Corrected error throwing
            
            if (!(await confirmImport(config.data))) return;
            for (let item in config.data) {
                localStorage.setItem(item, config.data[item]);
            }
            if (typeof showToast === 'function') showToast('备份已导入，3 秒后自动刷新本页面。', 'success'); else console.log("Config imported successfully.");
            setTimeout(() => {
                window.location.reload();
            }, 3000);
        } catch (error) {
            const message = (typeof error === 'string' ? error : (error instanceof Error ? error.message : '配置文件格式错误'));
            if (typeof showToast === 'function') showToast(`配置文件读取出错 (${message})`, 'error'); else console.error(`Config import error: ${message}`);
        }
    });
}

// 配置文件导出功能
async function exportConfig() {
    const config = {};
    const items = {};
    const settingsToExport = [
        'selectedAPIs',
        'customAPIs',
        'lvWebSitesV1',        // 网页源
        'lvSrcKnownV1',        // 源：曾经通过/启用的记录
        'lvSrcOverridesV1',    // 源：本地改过的地址
        'lvSrcPoolRev',        // 源池迁移标记
        'yellowFilterEnabled',
        PLAYER_CONFIG.adFilteringStorage,
        'autoplayEnabled',
        'lv-fs-dir',
        'doubanEnabled',
        'hasInitializedDefaults'
    ];
    settingsToExport.forEach(key => {
        const value = localStorage.getItem(key);
        if (value !== null) {
            items[key] = value;
        }
    });
    const viewingHistory = localStorage.getItem('viewingHistory'); // Assuming 'viewingHistory' is the key
    if (viewingHistory) {
        items['viewingHistory'] = viewingHistory;
    }
    // SEARCH_HISTORY_KEY is assumed to be global or defined elsewhere
    const searchHistory = localStorage.getItem(SEARCH_HISTORY_KEY); 
    if (searchHistory) {
        items[SEARCH_HISTORY_KEY] = searchHistory;
    }
    const times = Date.now().toString();
    config['name'] = 'LibreTV-Settings';
    config['time'] = times;
    config['cfgVer'] = '1.0.0';
    config['data'] = items;

    // sha256 is assumed to be global or in a utility file
    if (typeof sha256 !== 'function') {
        console.error("sha256 function not found. Cannot generate config hash for export.");
        if (typeof showToast === 'function') showToast('导出功能无法生成哈希。', 'error');
        return;
    }
    config['hash'] = await sha256(JSON.stringify(config['data']));
    saveStringAsFile(JSON.stringify(config), 'LibreTV-Settings_' + times + '.json');
}

// 将字符串保存为文件
function saveStringAsFile(content, fileName) {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' }); // Changed type to application/json
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

// 4.0.2：导入前列出会覆盖的内容（整包覆盖），确认后才写
function confirmImport(data) {
    return new Promise(function (resolve) {
        var keys = Object.keys(data || {});
        var hasHist = keys.indexOf('viewingHistory') >= 0;
        var hasSrc = keys.indexOf('customAPIs') >= 0 || keys.indexOf('selectedAPIs') >= 0;
        var hasWeb = keys.indexOf('lvWebSitesV1') >= 0;
        var lines = [];
        if (hasSrc) lines.push('· 采集源与勾选状态');
        if (hasWeb) lines.push('· 网页源清单');
        if (hasHist) lines.push('· 观看记录与播放进度');
        lines.push('· 开关与播放设置');
        var ui = window.LVSrcUI;
        if (!ui) {
            resolve(window.confirm('会覆盖当前设置、源和观看记录，确定导入？'));
            return;
        }
        ui.sheet('导入备份', '<div class="lv-src-confirm">这个包会整包覆盖下面这些内容（共 ' + keys.length + ' 项）：<br>'
            + lines.join('<br>') + '<br><br>现有的不在包里的项不会保留。</div>'
            + '<div class="lv-src-btnrow"><button class="lv-src-btn" type="button" data-no>取消</button>'
            + '<button class="lv-src-btn pri" type="button" data-yes>覆盖导入</button></div>', function (m) {
            m.querySelector('[data-no]').addEventListener('click', function () { ui.closeSheet(); resolve(false); });
            m.querySelector('[data-yes]').addEventListener('click', function () { ui.closeSheet(); resolve(true); });
        });
    });
}
