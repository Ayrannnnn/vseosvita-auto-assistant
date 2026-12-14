import SwiftUI
import WebKit

@MainActor final class StudyBrowser: NSObject, ObservableObject, WKNavigationDelegate {
    let web = WKWebView()
    @Published var address = "https://vseosvita.ua/"
    @Published var message = ""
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
        message = ""
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fixture") {
            web.loadHTMLString("""
            <meta name="viewport" content="width=device-width">
            <div class="question-item" data-quest_type="1">
            <div class="v-test-questions-title">Example 7 + 8</div>
            <div class="v-test-questions-radio-block"><input type="radio" id="a" name="opt"><label for="a">15</label></div>
            <div class="v-test-questions-radio-block"><input type="radio" id="b" name="opt"><label for="b">16</label></div>
            </div>
            """, baseURL:url)
            return
        }
        #endif
        web.load(URLRequest(url:url))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = web.url, allowed(url) { address = url.absoluteString }
    }

    func read() async throws -> (String, [[String:Any]]) {
        guard let url = web.url, allowed(url), let path = Bundle.main.url(forResource:"reader", withExtension:"js") else {
            throw URLError(.unsupportedURL)
        }
        let code = try String(contentsOf:path, encoding:.utf8)
        let value = try await web.callAsyncJavaScript(code + """
        ;
        const id = window.notaMobile.start('read');
        for(let i=0;i<400;i++){
            await new Promise(resolve=>setTimeout(resolve,50));
            const q=window.notaMobile.poll(id);
            if(q)return q;
        }
        """, arguments:[:], in:nil, contentWorld:.defaultClient)
        guard let data = value as? [String:Any], let text = data["text"] as? String,
              data["missing"] as? Int == 0 else { throw URLError(.cannotParseResponse) }
        return (text, data["images"] as? [[String:Any]] ?? [])
    }
}

struct SiteView: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context:Context) -> WKWebView { web }
    func updateUIView(_ view:WKWebView, context:Context) {}
}

struct BrowserSheet: View {
    @ObservedObject var site: StudyBrowser
    let capture: (String, [[String:Any]]) -> Void
    @Environment(\.dismiss) var dismiss
    @State private var reading = false
    var body: some View {
        VStack(spacing:12) {
            HStack {
                Button("Всеосвіта") { site.open("vseosvita.ua") }
                Button("На Урок") { site.open("naurok.com.ua") }
                Spacer()
                Button("Закрыть") { dismiss() }.accessibilityIdentifier("close")
            }
            HStack {
                Button { site.web.goBack() } label: { Image(systemName:"chevron.left") }
                TextField("Ссылка", text:$site.address).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit { site.open(site.address) }.accessibilityIdentifier("address")
                Button("Открыть") { site.open(site.address) }
            }
            SiteView(web:site.web)
            if !site.message.isEmpty { Text(site.message).font(.footnote) }
            Button(reading ? "Читаю…" : "Перенести в разбор") {
                reading = true
                Task {
                    defer { reading = false }
                    do {
                        let (text,images) = try await site.read()
                        capture(text,images)
                    } catch { site.message = "Откройте задание и дождитесь загрузки изображений" }
                }
            }.buttonStyle(.borderedProminent).disabled(reading).accessibilityIdentifier("capture")
        }.padding().onAppear { if site.web.url == nil { site.open(site.address) } }
    }
}
