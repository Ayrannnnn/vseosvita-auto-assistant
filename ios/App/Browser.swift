import SwiftUI
import WebKit

@MainActor final class StudyBrowser: NSObject, ObservableObject, WKNavigationDelegate {
    let web = WKWebView()
    @Published var address = "https://vseosvita.ua/"
    @Published var message = ""
    @Published var busy = false
    @Published var automatic = false
    @Published var key = ""
    @Published var naurok = false
    private var job: Task<Void,Never>?
    private var epoch = 0
    override init() {
        super.init()
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
    }

    func allowed(_ url: URL) -> Bool {
        guard url.scheme == "https", let host = url.host?.lowercased() else { return false }
        return ["vseosvita.ua","naurok.ua","naurok.com.ua"].contains { host == $0 || host.hasSuffix("." + $0) }
    }

    func open(_ input: String) {
        let text = input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard let url = URL(string:text.contains("://") ? text : "https://" + text), allowed(url) else {
            message = "Введите ссылку Всеосвіти или На Урок"; return
        }
        stop()
        message = ""
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            web.loadHTMLString("""
            <meta name="viewport" content="width=device-width">
            <div class="question-item" data-quest_type="1">
            <div class="v-test-questions-title">Example 7 + 8</div>
            <div class="v-test-questions-radio-block"><input type="radio" id="a" name="opt"><label for="a">15</label></div>
            <div class="v-test-questions-radio-block"><input type="radio" id="b" name="opt"><label for="b">16</label></div>
            </div><button onclick="if(document.getElementById('a').checked)document.body.innerHTML='<p>Done</p>'">Далі</button>
            """, baseURL:url)
            return
        }
        #endif
        web.load(URLRequest(url:url))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = web.url, allowed(url) { address = url.absoluteString; naurok = url.host?.contains("naurok.") == true }
    }


    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ text:String) { errorDescription = text }
    }

    func command(_ action:String, raw:String = "") async throws -> [String:Any] {
        try Task.checkCancellation()
        guard let url = web.url, allowed(url), let path = Bundle.main.url(forResource:"reader", withExtension:"js") else {
            throw Failure("Откройте тест на Всеосвіті или На Урок")
        }
        let code = try String(contentsOf:path, encoding:.utf8)
        let value = try await web.callAsyncJavaScript(code + """
        ;
        const id = window.notaMobile.start(op, response, true);
        for(let i=0;i<400;i++){
            await new Promise(resolve=>setTimeout(resolve,50));
            const q=window.notaMobile.poll(id);
            if(q)return q;
        }
        """, arguments:["op":action,"response":raw], in:nil, contentWorld:.defaultClient)
        try Task.checkCancellation()
        guard let data = value as? [String:Any] else { throw Failure("Время ожидания истекло") }
        if let error = data["error"] as? String { throw Failure(error) }
        return data
    }

    func generate(_ q:[String:Any]) async throws -> String {
        guard let text = q["text"] as? String, let rule = q["rule"] as? String,
              q["missing"] as? Int == 0 else { throw Failure("Дождитесь загрузки задания и изображений") }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fixture") && text.contains("Example") { return "[1]" }
        #endif
        let endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"
        var request = URLRequest(url: URL(string:endpoint)!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField:"Content-Type")
        request.setValue(key.trimmingCharacters(in:.whitespacesAndNewlines), forHTTPHeaderField:"x-goog-api-key")
        let parts:[[String:Any]] = [["text":"Розв’яжи завдання. " + rule + "\n" + text]] + (q["images"] as? [[String:Any]] ?? [])
        var config:[String:Any] = ["temperature":0.1]
        if q["json"] as? Bool == true { config["responseMimeType"] = "application/json" }
        if q["singleChoice"] as? Bool == true {
            let schema:[String:Any] = ["type":"ARRAY","items":["type":"INTEGER"],"minItems":1,"maxItems":1]
            config["responseSchema"] = schema
        }
        request.httpBody = try JSONSerialization.data(withJSONObject:["contents":[["parts":parts]],"generationConfig":config])
        let (data,response) = try await URLSession.shared.data(for:request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw Failure(status == 429 ? "Лимит Gemini исчерпан" : "Gemini HTTP \(status). Проверьте ключ и доступ к модели") }
        let json = try JSONSerialization.jsonObject(with:data) as? [String:Any]
        let candidate = (json?["candidates"] as? [[String:Any]])?.first
        let content = candidate?["content"] as? [String:Any]
        let output = content?["parts"] as? [[String:Any]] ?? []
        let raw = output.filter { $0["thought"] as? Bool != true }.compactMap { $0["text"] as? String }.joined()
        guard !raw.isEmpty else { throw Failure("Gemini не вернул текст") }
        return raw
    }

    func stop() {
        epoch += 1
        job?.cancel()
        busy = false
        automatic = false
        message = "Остановлено"
    }

    func run(_ mode:String) {
        guard !busy else { return }
        epoch += 1
        let ticket = epoch
        busy = true
        automatic = mode == "auto"
        job = Task {
            defer { if epoch == ticket { busy = false; automatic = false } }
            do {
                if mode == "next" {
                    let next = try await command("next")
                    message = next["sent"] as? Bool == true ? "" : "Кнопка перехода недоступна"
                    return
                }
                repeat {
                    try Task.checkCancellation()
                    message = "Читаю вопрос…"
                    let q = try await command("read")
                    message = "Решаю…"
                    let raw = try await generate(q)
                    let result = try await command("answer",raw:raw)
                    message = result["display"] as? String ?? ""
                    guard result["applied"] as? Bool == true else { message += " · Выберите вручную"; return }
                    if !automatic { return }
                    try await Task.sleep(nanoseconds:1_200_000_000)
                    let submit = try await command("submit")
                    guard submit["sent"] as? Bool == true else { message += " · Проверьте выбор"; return }
                    var changed = false
                    for _ in 0..<30 {
                        try await Task.sleep(nanoseconds:400_000_000)
                        let check = try await command("changed")
                        if check["changed"] as? Bool == true { changed = true; break }
                    }
                    guard changed else { message = "Следующий вопрос не найден"; return }
                } while automatic
            } catch { if epoch == ticket { message = error.localizedDescription } }
        }
    }
}

struct SiteView: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context:Context) -> WKWebView { web }
    func updateUIView(_ view:WKWebView, context:Context) {}
}
