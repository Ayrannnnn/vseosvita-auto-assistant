import SwiftUI

@main
struct NotaApp: App {
    var body: some Scene {
        WindowGroup { StudyView().preferredColorScheme(.dark) }
    }
}

struct StudyView: View {
    @State private var key = ""
    @State private var question = ""
    @State private var answer = ""
    @State private var busy = false
    @StateObject private var site = StudyBrowser()
    @State private var showingBrowser = false
    @State private var images: [[String:Any]] = []
    private let lime = Color(red: 0.77, green: 0.96, blue: 0.54)

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button { showingBrowser = true } label: {
                        Label("Всеосвіта и На Урок", systemImage: "globe")
                    }.accessibilityIdentifier("browser")
                }.disabled(busy)
                Section("Тренировка") {
                    TextField("Вставьте задание", text: Binding(get: { question }, set: {
                        question = $0; answer = ""; images = []
                    }), axis: .vertical)
                        .lineLimit(4...12)
                        .accessibilityIdentifier("question")
                    if !images.isEmpty { Text("Изображений для отправки: \(images.count)") }
                    SecureField("Ключ Gemini", text: $key)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }.disabled(busy)
                Section {
                    Button {
                        busy = true
                        answer = ""
                        Task { await explain() }
                    } label: {
                        Text(busy ? "Подождите…" : "Разобрать задание")
                            .bold().frame(maxWidth: .infinity).foregroundColor(.black)
                    }
                    .listRowBackground(lime)
                    .accessibilityIdentifier("solve")
                    .disabled(busy || key.isEmpty || question.isEmpty)
                } footer: {
                    Text("Текст и прикреплённые изображения отправляются Google Gemini только по нажатию кнопки. Ключ хранится в памяти до закрытия приложения.")
                }
                if !answer.isEmpty {
                    Section("Разбор") { Text(answer).textSelection(.enabled) }
                }
                Section("Расширение Safari") {
                    Text("Включите Nota в настройках расширений Safari. На Всеосвіті или На Урок откройте Nota через меню страницы и разрешите доступ к сайту. Ключ для панели вводится отдельно.")
                }
            }.navigationTitle("Nota").tint(lime)
            .sheet(isPresented: $showingBrowser) {
                BrowserSheet(site:site) { text, attachments in
                    question = text; images = attachments; answer = ""; showingBrowser = false
                }
            }
        }
    }

    struct Reply: Decodable {
        struct Candidate: Decodable {
            struct Content: Decodable {
                struct Part: Decodable { let text: String?; let thought: Bool? }
                let parts: [Part]
            }
            let content: Content?
        }
        let candidates: [Candidate]?
    }

    @MainActor private func explain() async {
        defer { busy = false }
        do {
            let endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"
            var request = URLRequest(url: URL(string: endpoint)!)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(key.trimmingCharacters(in: .whitespacesAndNewlines), forHTTPHeaderField: "x-goog-api-key")
            let prompt = "Объясни решение по шагам на языке задания. Добавь способ проверки.\n" + question
            let partsToSend: [[String:Any]] = [["text": prompt]] + images
            request.httpBody = try JSONSerialization.data(withJSONObject: ["contents": [["parts": partsToSend]]])
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let status = (response as? HTTPURLResponse)?.statusCode else { throw URLError(.badServerResponse) }
            guard status == 200 else { answer = "Gemini HTTP \(status)"; return }
            let reply = try JSONDecoder().decode(Reply.self, from: data)
            let parts = reply.candidates?.first?.content?.parts ?? []
            answer = parts.filter { $0.thought != true }.compactMap { $0.text }.joined()
            if answer.isEmpty { answer = "Gemini не вернул текст." }
        } catch { answer = "Не удалось получить разбор. " + error.localizedDescription }
    }
}
