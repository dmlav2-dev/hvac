// app.js - Полная логика приложения HVAC Pro Engineer для VK Mini Apps

// ==================== ГЛОБАЛЬНЫЕ ПЕРЕМЕННЫЕ ====================
let currentModule = 'pump';
let favorites = JSON.parse(localStorage.getItem('hvacFavorites')) || [];
let charts = {};
let calculationHistory = JSON.parse(localStorage.getItem('hvacHistory')) || [];
let vkUserInfo = null;

// ==================== ИНИЦИАЛИЗАЦИЯ VK BRIDGE ====================
vkBridge.send('VKWebAppInit');

// Получаем информацию о пользователе
vkBridge.send('VKWebAppGetUserInfo')
    .then(data => {
        vkUserInfo = data;
        console.log('Пользователь VK:', data);
        
        // Показываем приветствие
        showToast(`Привет, ${data.first_name}!`, 'success');
    })
    .catch(error => {
        console.log('Не удалось получить данные пользователя', error);
    });

// ==================== ИНИЦИАЛИЗАЦИЯ ПРИ ЗАГРУЗКЕ ====================
document.addEventListener('DOMContentLoaded', function() {
    initializeApp();
    loadFavorites();
    updateHistoryDisplay();
    toggleDuctWidth(); // Инициализация поля ширины воздуховода
});

function initializeApp() {
    // Показываем модуль по умолчанию
    switchModule('pump');
    
    // Инициализируем графики
    initCharts();
    
    // Добавляем обработчики событий для всех input
    addInputListeners();
    
    // Загружаем сохраненные значения
    loadSavedValues();
}

// ==================== НАВИГАЦИЯ ПО МОДУЛЯМ ====================
function switchModule(moduleId, event) {
    currentModule = moduleId;
    
    // Обновляем активный таб
    document.querySelectorAll('.module-tab').forEach(tab => {
        tab.classList.remove('active');
    });
    if (event) {
        event.target.classList.add('active');
    } else {
        // Если event нет, ищем таб по data-атрибуту
        document.querySelector(`[onclick="switchModule('${moduleId}', event)"]`).classList.add('active');
    }
    
    // Показываем соответствующий контент
    document.querySelectorAll('.content-area').forEach(area => {
        area.classList.remove('active');
    });
    document.getElementById(`${moduleId}Module`).classList.add('active');
    
    // Загружаем сохраненные значения для этого модуля
    loadModuleValues(moduleId);
}

function toggleDuctWidth() {
    const ductType = document.getElementById('ductType').value;
    const ductWidthGroup = document.getElementById('ductWidthGroup');
    
    if (ductType === 'round') {
        ductWidthGroup.style.display = 'none';
    } else {
        ductWidthGroup.style.display = 'block';
    }
}

// ==================== РАСЧЕТ НАСОСОВ ====================
function calculatePump() {
    showLoading();
    
    try {
        // Получаем значения из формы
        const flow = parseFloat(document.getElementById('pumpFlow').value) || 0;
        const head = parseFloat(document.getElementById('pumpHead').value) || 0;
        const density = parseFloat(document.getElementById('fluidDensity').value) || 1000;
        const efficiency = parseFloat(document.getElementById('pumpEfficiency').value) || 70;
        
        if (flow <= 0 || head <= 0) {
            showToast('Введите корректные значения расхода и напора', 'warning');
            hideLoading();
            return;
        }
        
        // Расчет мощности на валу
        const powerHydraulic = (flow * head * density * 9.81) / 3600000; // кВт
        const powerShaft = powerHydraulic / (efficiency / 100);
        const powerMotor = powerShaft * 1.1; // С запасом 10%
        
        // Расчет NPSH (кавитационный запас)
        const atmosphericPressure = 101.3; // кПа
        const vaporPressure = parseFloat(document.getElementById('vaporPressure').value) || 2.34; // кПа при 20°C
        const suctionHead = parseFloat(document.getElementById('suctionHead').value) || 0;
        const frictionLosses = parseFloat(document.getElementById('frictionLosses').value) || 0;
        
        const npshAvailable = (atmosphericPressure - vaporPressure) * 10.2 / density + suctionHead - frictionLosses;
        const npshRequired = head * 0.2; // Примерное значение, обычно из каталога насоса
        
        // Обновляем результаты
        document.getElementById('hydraulicPower').querySelector('.result-value').textContent = powerHydraulic.toFixed(2);
        document.getElementById('shaftPower').querySelector('.result-value').textContent = powerShaft.toFixed(2);
        document.getElementById('motorPower').querySelector('.result-value').textContent = Math.ceil(powerMotor / 0.55) * 0.55; // Округление до стандартного размера
        document.getElementById('npshValue').textContent = npshAvailable.toFixed(2);
        
        // Обновляем статус кавитации
        updateCavitationStatus(npshAvailable, npshRequired);
        
        // Обновляем график
        updatePumpCurve(flow, head, efficiency);
        
        // Добавляем в историю
        addToHistory('pump', {
            flow, head, density, efficiency,
            result: { powerHydraulic, powerShaft }
        });
        
        // Сохраняем значения
        saveModuleValues('pump');
        
        showToast('Расчет выполнен успешно', 'success');
        
    } catch (error) {
        showToast('Ошибка при расчете: ' + error.message, 'error');
    } finally {
        hideLoading();
    }
}

function updateCavitationStatus(available, required) {
    const statusElement = document.getElementById('cavitationStatus');
    const diff = available - required;
    
    if (diff > 2) {
        statusElement.innerHTML = '<span class="status-ok">✓ Кавитации нет</span>';
        document.getElementById('npshResult').classList.remove('warning', 'critical');
    } else if (diff > 0) {
        statusElement.innerHTML = '<span class="status-warning">⚠ Близко к кавитации</span>';
        document.getElementById('npshResult').classList.add('warning');
        document.getElementById('npshResult').classList.remove('critical');
    } else {
        statusElement.innerHTML = '<span class="status-critical">❌ Кавитация!</span>';
        document.getElementById('npshResult').classList.add('critical');
        document.getElementById('npshResult').classList.remove('warning');
    }
}

function updatePumpCurve(flow, head, efficiency) {
    if (charts.pumpCurve) {
        charts.pumpCurve.destroy();
    }
    
    const ctx = document.getElementById('pumpChart').getContext('2d');
    
    // Генерируем точки для графика
    const flowPoints = [];
    const headPoints = [];
    const effPoints = [];
    
    for (let i = 0; i <= 10; i++) {
        const q = flow * i / 5;
        flowPoints.push(q);
        
        // Параболическая характеристика насоса
        const h = head * (1 - 0.05 * Math.pow(i/5 - 1, 2));
        headPoints.push(Math.max(0, h));
        
        // КПД - колоколообразная кривая
        const e = efficiency * (1 - 0.1 * Math.pow(i/5 - 1, 2));
        effPoints.push(Math.max(0, e));
    }
    
    charts.pumpCurve = new Chart(ctx, {
        type: 'line',
        data: {
            labels: flowPoints.map(q => q.toFixed(1)),
            datasets: [{
                label: 'Напор, м',
                data: headPoints,
                borderColor: '#00f2ff',
                backgroundColor: 'rgba(0, 242, 255, 0.1)',
                yAxisID: 'y-head',
                tension: 0.4
            }, {
                label: 'КПД, %',
                data: effPoints,
                borderColor: '#00ff88',
                backgroundColor: 'rgba(0, 255, 136, 0.1)',
                yAxisID: 'y-eff',
                tension: 0.4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    labels: { color: '#e2e8f0' }
                }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(148, 163, 184, 0.2)' },
                    ticks: { color: '#94a3b8' },
                    title: { display: true, text: 'Расход, м³/ч', color: '#94a3b8' }
                },
                'y-head': {
                    type: 'linear',
                    position: 'left',
                    grid: { color: 'rgba(0, 242, 255, 0.1)' },
                    ticks: { color: '#00f2ff' },
                    title: { display: true, text: 'Напор, м', color: '#00f2ff' }
                },
                'y-eff': {
                    type: 'linear',
                    position: 'right',
                    grid: { display: false },
                    ticks: { color: '#00ff88' },
                    title: { display: true, text: 'КПД, %', color: '#00ff88' }
                }
            }
        }
    });
}

// ==================== РАСЧЕТ ВОЗДУШНЫХ ПОТОКОВ ====================
function calculateAirFlow() {
    showLoading();
    
    try {
        const airFlow = parseFloat(document.getElementById('airFlow').value) || 0;
        const ductSize = parseFloat(document.getElementById('ductSize').value) || 0;
        const ductType = document.getElementById('ductType').value;
        
        if (airFlow <= 0 || ductSize <= 0) {
            showToast('Введите корректные значения', 'warning');
            hideLoading();
            return;
        }
        
        // Расчет скорости воздуха
        let area;
        if (ductType === 'round') {
            area = Math.PI * Math.pow(ductSize / 1000 / 2, 2);
        } else {
            const width = parseFloat(document.getElementById('ductWidth').value) || ductSize;
            area = (ductSize / 1000) * (width / 1000);
        }
        
        const velocity = airFlow / 3600 / area;
        
        // Расчет потерь давления
        const density = 1.2; // кг/м³
        const frictionFactor = 0.02; // Примерный коэффициент
        const length = parseFloat(document.getElementById('ductLength').value) || 10;
        const diameter = 4 * area / (Math.PI * 2 * Math.sqrt(area / Math.PI)); // Эквивалентный диаметр
        
        const pressureLoss = frictionFactor * (length / diameter) * (density * Math.pow(velocity, 2) / 2);
        
        // Рекомендации по скорости
        let velocityStatus = '';
        let velocityClass = '';
        
        if (velocity < 2) {
            velocityStatus = 'Низкая скорость';
            velocityClass = 'status-warning';
        } else if (velocity > 8) {
            velocityStatus = 'Высокая скорость';
            velocityClass = 'status-warning';
        } else {
            velocityStatus = 'Оптимальная скорость';
            velocityClass = 'status-ok';
        }
        
        // Обновляем результаты
        document.getElementById('airVelocity').textContent = velocity.toFixed(2);
        document.getElementById('pressureLossAir').textContent = pressureLoss.toFixed(2);
        document.getElementById('equivalentDiameter').textContent = (diameter * 1000).toFixed(0);
        document.getElementById('velocityStatus').innerHTML = `<span class="${velocityClass}">${velocityStatus}</span>`;
        
        showToast('Расчет выполнен успешно', 'success');
        
    } catch (error) {
        showToast('Ошибка при расчете: ' + error.message, 'error');
    } finally {
        hideLoading();
    }
}

// ==================== РАСЧЕТ ТРУБОПРОВОДОВ ====================
function calculatePipe() {
    showLoading();
    
    try {
        const flow = parseFloat(document.getElementById('pipeFlow').value) || 0;
        const diameter = parseFloat(document.getElementById('pipeDiameter').value) || 0;
        const length = parseFloat(document.getElementById('pipeLength').value) || 100;
        const roughness = parseFloat(document.getElementById('pipeRoughness').value) || 0.045;
        
        if (flow <= 0 || diameter <= 0) {
            showToast('Введите корректные значения', 'warning');
            hideLoading();
            return;
        }
        
        // Площадь сечения
        const area = Math.PI * Math.pow(diameter / 1000 / 2, 2);
        
        // Скорость
        const velocity = flow / 3600 / area;
        
        // Число Рейнольдса
        const kinematicViscosity = 1e-6; // м²/с для воды при 20°C
        const re = velocity * (diameter / 1000) / kinematicViscosity;
        
        // Коэффициент трения (формула Колбрука-Уайта)
        let frictionFactor;
        if (re < 2000) {
            frictionFactor = 64 / re; // Ламинарный режим
        } else {
            // Турбулентный режим (итерационное решение)
            const eps = roughness / diameter;
            frictionFactor = 0.25 / Math.pow(Math.log10(eps/3.7 + 5.74/Math.pow(re, 0.9)), 2);
        }
        
        // Потери напора
        const headLoss = frictionFactor * length / (diameter / 1000) * Math.pow(velocity, 2) / (2 * 9.81);
        
        // Потери давления
        const pressureLoss = headLoss * 1000 * 9.81 / 1000; // кПа
        
        // Обновляем результаты
        document.getElementById('pipeVelocity').textContent = velocity.toFixed(2);
        document.getElementById('reynoldsNumber').textContent = re.toFixed(0);
        document.getElementById('frictionFactor').textContent = frictionFactor.toFixed(4);
        document.getElementById('headLoss').textContent = headLoss.toFixed(2);
        document.getElementById('pipePressureLoss').textContent = pressureLoss.toFixed(2);
        
        // Определяем режим течения
        let flowRegime = '';
        let regimeClass = '';
        
        if (re < 2000) {
            flowRegime = 'Ламинарный';
            regimeClass = 'status-ok';
        } else if (re < 4000) {
            flowRegime = 'Переходный';
            regimeClass = 'status-warning';
        } else {
            flowRegime = 'Турбулентный';
            regimeClass = 'status-warning';
        }
        
        document.getElementById('flowRegime').innerHTML = `<span class="${regimeClass}">${flowRegime}</span>`;
        
        showToast('Расчет выполнен успешно', 'success');
        
    } catch (error) {
        showToast('Ошибка при расчете: ' + error.message, 'error');
    } finally {
        hideLoading();
    }
}

// ==================== РАБОТА С ИЗБРАННЫМ ====================
function saveToFavorites() {
    const currentValues = getCurrentModuleValues(currentModule);
    const name = prompt('Введите название для сохраненного расчета:');
    
    if (!name) return;
    
    const favorite = {
        id: Date.now(),
        name: name,
        module: currentModule,
        values: currentValues,
        date: new Date().toLocaleString()
    };
    
    favorites.push(favorite);
    localStorage.setItem('hvacFavorites', JSON.stringify(favorites));
    
    loadFavorites();
    showToast('Расчет сохранен в избранное', 'success');
}

function loadFavorites() {
    const container = document.getElementById('favoritesList');
    if (!container) return;
    
    if (favorites.length === 0) {
        container.innerHTML = '<p style="text-align: center; color: var(--muted); padding: 20px;">Нет сохраненных расчетов</p>';
        return;
    }
    
    let html = '';
    favorites.reverse().forEach(fav => {
        html += `
            <div class="fav-item">
                <div class="fav-info">
                    <h4>${fav.name}</h4>
                    <p>${getModuleName(fav.module)} • ${fav.date}</p>
                </div>
                <div class="fav-actions">
                    <button class="icon-btn" onclick="loadFavorite(${fav.id})" title="Загрузить">📂</button>
                    <button class="icon-btn" onclick="deleteFavorite(${fav.id})" title="Удалить">🗑️</button>
                </div>
            </div>
        `;
    });
    
    container.innerHTML = html;
}

function loadFavorite(id) {
    const favorite = favorites.find(f => f.id === id);
    if (!favorite) return;
    
    // Переключаем модуль
    const event = { target: document.querySelector(`[onclick="switchModule('${favorite.module}', event)"]`) };
    switchModule(favorite.module, event);
    
    // Загружаем значения
    for (let [key, value] of Object.entries(favorite.values)) {
        const element = document.getElementById(key);
        if (element) {
            element.value = value;
        }
    }
    
    // Запускаем расчет
    setTimeout(() => {
        switch (favorite.module) {
            case 'pump': calculatePump(); break;
            case 'air': calculateAirFlow(); break;
            case 'pipe': calculatePipe(); break;
        }
    }, 100);
    
    closeModal('favoritesModal');
    showToast('Расчет загружен', 'success');
}

function deleteFavorite(id) {
    if (!confirm('Удалить расчет из избранного?')) return;
    
    favorites = favorites.filter(f => f.id !== id);
    localStorage.setItem('hvacFavorites', JSON.stringify(favorites));
    loadFavorites();
    showToast('Расчет удален', 'success');
}

// ==================== ИСТОРИЯ РАСЧЕТОВ ====================
function addToHistory(module, data) {
    calculationHistory.unshift({
        id: Date.now(),
        module: module,
        data: data,
        date: new Date().toLocaleString()
    });
    
    // Ограничиваем историю 50 записями
    if (calculationHistory.length > 50) {
        calculationHistory.pop();
    }
    
    localStorage.setItem('hvacHistory', JSON.stringify(calculationHistory));
    updateHistoryDisplay();
}

function updateHistoryDisplay() {
    const container = document.getElementById('historyList');
    if (!container) return;
    
    if (calculationHistory.length === 0) {
        container.innerHTML = '<p style="text-align: center; color: var(--muted); padding: 20px;">Нет истории расчетов</p>';
        return;
    }
    
    let html = '';
    calculationHistory.slice(0, 10).forEach(item => {
        html += `
            <div class="history-item" style="padding: 10px; border-bottom: 1px solid var(--border);">
                <small style="color: var(--muted);">${item.date}</small>
                <div style="display: flex; justify-content: space-between; align-items: center;">
                    <span>${getModuleName(item.module)}</span>
                    <button class="icon-btn" onclick="loadHistoryItem(${item.id})" style="width: 30px; height: 30px;">📋</button>
                </div>
            </div>
        `;
    });
    
    container.innerHTML = html;
}

function loadHistoryItem(id) {
    const item = calculationHistory.find(i => i.id === id);
    if (!item) return;
    
    const event = { target: document.querySelector(`[onclick="switchModule('${item.module}', event)"]`) };
    switchModule(item.module, event);
    showToast('Расчет загружен из истории', 'success');
}

// ==================== ЭКСПОРТ ДАННЫХ ====================
function exportPDF() {
    showLoading();
    
    try {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();
        
        // Заголовок
        doc.setFontSize(20);
        doc.setTextColor(0, 242, 255);
        doc.text('HVAC Pro Engineer - Отчет', 20, 20);
        
        doc.setFontSize(12);
        doc.setTextColor(100, 100, 100);
        doc.text(`Дата: ${new Date().toLocaleString()}`, 20, 30);
        doc.text(`Модуль: ${getModuleName(currentModule)}`, 20, 37);
        
        // Добавляем результаты
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(14);
        doc.text('Результаты расчета:', 20, 50);
        
        const results = document.querySelectorAll(`#${currentModule}Module .result-item`);
        let yPos = 60;
        
        results.forEach(item => {
            const label = item.querySelector('.result-label')?.textContent || '';
            const value = item.querySelector('.result-value')?.textContent || '';
            const unit = item.querySelector('.result-unit')?.textContent || '';
            
            doc.setFontSize(10);
            doc.text(`${label}: ${value} ${unit}`, 20, yPos);
            yPos += 7;
        });
        
        // Сохраняем PDF
        doc.save(`hvac-report-${Date.now()}.pdf`);
        
        closeModal('exportModal');
        showToast('PDF сохранен', 'success');
        
    } catch (error) {
        showToast('Ошибка при создании PDF', 'error');
    } finally {
        hideLoading();
    }
}

function exportCSV() {
    try {
        let csv = 'Параметр,Значение,Единицы\n';
        
        const results = document.querySelectorAll(`#${currentModule}Module .result-item`);
        
        results.forEach(item => {
            const label = item.querySelector('.result-label')?.textContent || '';
            const value = item.querySelector('.result-value')?.textContent || '';
            const unit = item.querySelector('.result-unit')?.textContent || '';
            
            csv += `${label},${value},${unit}\n`;
        });
        
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `hvac-data-${Date.now()}.csv`;
        a.click();
        
        closeModal('exportModal');
        showToast('CSV файл сохранен', 'success');
        
    } catch (error) {
        showToast('Ошибка при создании CSV', 'error');
    }
}

function shareResults() {
    const results = document.querySelectorAll(`#${currentModule}Module .result-item`);
    let shareText = `HVAC Pro Engineer - ${getModuleName(currentModule)}\n\n`;
    
    results.forEach(item => {
        const label = item.querySelector('.result-label')?.textContent || '';
        const value = item.querySelector('.result-value')?.textContent || '';
        const unit = item.querySelector('.result-unit')?.textContent || '';
        
        shareText += `${label}: ${value} ${unit}\n`;
    });
    
    shareText += `\nРассчитано в HVAC Pro Engineer`;
    
    if (navigator.share) {
        navigator.share({
            title: 'HVAC Pro Engineer - Результаты',
            text: shareText
        }).catch(() => {
            copyToClipboard(shareText);
        });
    } else {
        copyToClipboard(shareText);
    }
}

function shareInVK() {
    const results = document.querySelectorAll(`#${currentModule}Module .result-item`);
    let message = `HVAC Pro Engineer - ${getModuleName(currentModule)}\n\n`;
    
    results.forEach(item => {
        const label = item.querySelector('.result-label')?.textContent || '';
        const value = item.querySelector('.result-value')?.textContent || '';
        const unit = item.querySelector('.result-unit')?.textContent || '';
        
        message += `${label}: ${value} ${unit}\n`;
    });
    
    message += `\n#HVAC #ИнженерныйКалькулятор`;
    
    // Отправка через VK Bridge
    vkBridge.send('VKWebAppShare', {
        link: window.location.href,
        message: message
    }).then(data => {
        showToast('Поделились в ВК', 'success');
    }).catch(error => {
        showToast('Ошибка при публикации', 'error');
    });
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast('Скопировано в буфер обмена', 'success');
    }).catch(() => {
        showToast('Ошибка при копировании', 'error');
    });
}

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================
function getModuleName(moduleId) {
    const names = {
        'pump': 'Насосы',
        'air': 'Воздушные потоки',
        'pipe': 'Трубопроводы',
        'cooling': 'Холодильные машины',
        'heating': 'Отопление',
        'psychro': 'Психрометрия'
    };
    return names[moduleId] || moduleId;
}

function getCurrentModuleValues(moduleId) {
    const values = {};
    const inputs = document.querySelectorAll(`#${moduleId}Module input, #${moduleId}Module select`);
    
    inputs.forEach(input => {
        if (input.id) {
            values[input.id] = input.value;
        }
    });
    
    return values;
}

function loadModuleValues(moduleId) {
    const saved = JSON.parse(localStorage.getItem(`hvac_${moduleId}_values`)) || {};
    
    for (let [key, value] of Object.entries(saved)) {
        const element = document.getElementById(key);
        if (element) {
            element.value = value;
        }
    }
}

function saveModuleValues(moduleId) {
    const values = getCurrentModuleValues(moduleId);
    localStorage.setItem(`hvac_${moduleId}_values`, JSON.stringify(values));
}

function loadSavedValues() {
    loadModuleValues('pump');
    loadModuleValues('air');
    loadModuleValues('pipe');
}

function addInputListeners() {
    // Автоматический расчет при изменении значений (опционально)
    document.querySelectorAll('input').forEach(input => {
        input.addEventListener('change', function() {
            if (this.closest('.content-area.active')) {
                // Можно добавить автоматический расчет
            }
        });
    });
}

function initCharts() {
    // Инициализация пустых графиков
    const pumpCtx = document.getElementById('pumpChart')?.getContext('2d');
    if (pumpCtx) {
        charts.pumpCurve = new Chart(pumpCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: []
            },
            options: {
                responsive: true,
                maintainAspectRatio: false
            }
        });
    }
}

// ==================== УПРАВЛЕНИЕ МОДАЛЬНЫМИ ОКНАМИ ====================
function openModal(modalId) {
    document.getElementById(modalId).classList.add('show');
}

function closeModal(modalId) {
    document.getElementById(modalId).classList.remove('show');
}

// ==================== TOAST УВЕДОМЛЕНИЯ ====================
function showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast show';
    
    // Меняем цвет в зависимости от типа
    if (type === 'success') {
        toast.style.background = 'linear-gradient(135deg, #00ff88, #00cc66)';
    } else if (type === 'error') {
        toast.style.background = 'linear-gradient(135deg, #ff6b6b, #ff4444)';
    } else if (type === 'warning') {
        toast.style.background = 'linear-gradient(135deg, #ffc107, #ff9800)';
    } else {
        toast.style.background = 'linear-gradient(135deg, #00f2ff, #00ff88)';
    }
    
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

// ==================== ЗАГРУЗКА ====================
function showLoading() {
    document.getElementById('loading').classList.add('show');
}

function hideLoading() {
    setTimeout(() => {
        document.getElementById('loading').classList.remove('show');
    }, 300);
}

// ==================== ПЕЧАТЬ ====================
function printReport() {
    window.print();
    closeModal('exportModal');
}

// ==================== БЫСТРЫЕ ДЕЙСТВИЯ ====================
function clearInputs() {
    if (!confirm('Очистить все поля ввода?')) return;
    
    const inputs = document.querySelectorAll(`#${currentModule}Module input`);
    inputs.forEach(input => {
        if (input.type !== 'button' && input.type !== 'submit') {
            input.value = '';
        }
    });
    
    showToast('Поля очищены', 'success');
}

function useTypicalValues() {
    const typical = {
        pump: {
            pumpFlow: '50',
            pumpHead: '30',
            pumpEfficiency: '75',
            fluidDensity: '1000',
            vaporPressure: '2.34',
            suctionHead: '3',
            frictionLosses: '1'
        },
        air: {
            airFlow: '5000',
            ductSize: '400',
            ductLength: '20',
            ductWidth: '400'
        },
        pipe: {
            pipeFlow: '30',
            pipeDiameter: '100',
            pipeLength: '100',
            pipeRoughness: '0.045'
        }
    };
    
    const values = typical[currentModule];
    if (!values) {
        showToast('Нет типовых значений для этого модуля', 'warning');
        return;
    }
    
    for (let [key, value] of Object.entries(values)) {
        const element = document.getElementById(key);
        if (element) {
            element.value = value;
        }
    }
    
    showToast('Типовые значения загружены', 'success');
}

// ==================== VK СПЕЦИФИЧНЫЕ ФУНКЦИИ ====================
function showVKUserInfo() {
    if (vkUserInfo) {
        showToast(`${vkUserInfo.first_name} ${vkUserInfo.last_name}`, 'info');
    }
}

function closeApp() {
    vkBridge.send('VKWebAppClose', {
        status: 'success',
        payload: {}
    });
}

// Экспортируем функции в глобальную область
window.switchModule = switchModule;
window.calculatePump = calculatePump;
window.calculateAirFlow = calculateAirFlow;
window.calculatePipe = calculatePipe;
window.saveToFavorites = saveToFavorites;
window.openModal = openModal;
window.closeModal = closeModal;
window.exportPDF = exportPDF;
window.exportCSV = exportCSV;
window.shareResults = shareResults;
window.shareInVK = shareInVK;
window.printReport = printReport;
window.clearInputs = clearInputs;
window.useTypicalValues = useTypicalValues;
window.loadFavorite = loadFavorite;
window.deleteFavorite = deleteFavorite;
window.loadHistoryItem = loadHistoryItem;
window.toggleDuctWidth = toggleDuctWidth;
window.showVKUserInfo = showVKUserInfo;
window.closeApp = closeApp;