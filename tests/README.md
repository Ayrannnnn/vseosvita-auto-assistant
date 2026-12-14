# Проверка Nota 10.9.0

Для браузерных сценариев нужны Node.js, установленный Chrome и Firefox из Playwright. Команды для PowerShell из корня проекта:

```powershell
npm install --no-save --package-lock=false playwright-core
npx playwright-core install firefox
node --test tests/*.test.cjs
./tests/public-previews.ps1
node tests/questions.browser.cjs chrome
node tests/questions.browser.cjs firefox
node tests/fullscreen.browser.cjs chrome
node tests/fullscreen.browser.cjs firefox
```

Для автономного прогона пропустите public-previews.ps1 и оставьте переменную NOTA_PREVIEWS незаданной. При наличии этой переменной сценарий также читает публичные примеры из временной папки. Если автор изменил или удалил пример, загрузчик укажет, какой формат больше недоступен.

## Safari и Userscripts

Из корня проекта с установленным playwright-core выполните следующие команды. Для прогона Chrome нужен установленный браузер Google Chrome.

```powershell
npx playwright-core install webkit
node safari/build.cjs --check
node safari/test.cjs --webkit
node safari/test.cjs --chrome
```

После изменений в общем модуле, `safari/app.js`, `panel.html` или метаданных выполните `node safari/build.cjs`. Команда создаёт самодостаточный файл `safari/nota.user.js`. Флаг `--screenshots` у браузерного теста обновляет изображения для инструкции.

## Границы проверки

- Публичные страницы Всеосвіти дают разметку 13 типов из каталога. На Урок даёт пример с отдельной пометкой о нескольких ответах. Проверяется распознавание. В режиме просмотра поля могут быть недоступны для ввода.
- Интерактивные сценарии выполняются на локальных страницах. Playwright перехватывает навигацию, а подмена GM_xmlhttpRequest возвращает подготовленные ответы без обращения к Gemini. Проверяются выбор, запись, последовательность событий, задержка появления кнопки и переходы.
- Прогон не отправляет ответы на образовательные платформы и не проверяет точность Gemini или оценку сервером. Для соединения пар и сортировки поведение реальных виджетов может отличаться. Если скрипт не видит подтверждения выбора, проверьте задание вручную.
