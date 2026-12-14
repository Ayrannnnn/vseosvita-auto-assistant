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
    private let lime = Color(red: 0.77, green: 0.96, blue: 0.54)

    var body: some View {
        NavigationStack {
            Form {
                Section("Тренировка") {
                    TextField("Вставьте задание", text: $question, axis: .vertical)
                        .lineLimit(4...12)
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
                    .disabled(busy || key.isEmpty || question.isEmpty)
                } footer: {
                    Text("Текст отправляется в Google Gemini по нажатию кнопки. Не добавляйте личные данные. Ключ хранится только в памяти приложения.")
                }
                if !answer.isEmpty {
                    Section("Разбор") { Text(answer).textSelection(.enabled) }
                }
                Section("Расширение Safari") {
                    Text("Включите Nota в настройках расширений Safari. На Всеосвіті или На Урок откройте Nota через меню страницы и разрешите доступ к сайту. Ключ для панели вводится отдельно.")
                }
            }.navigationTitle("Nota").tint(lime)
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
            let endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
            var request = URLRequest(url: URL(string: endpoint)!)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(key.trimmingCharacters(in: .whitespacesAndNewlines), forHTTPHeaderField: "x-goog-api-key")
            let prompt = "Объясни решение по шагам на языке задания. Добавь способ проверки.\n" + question
            request.httpBody = try JSONSerialization.data(withJSONObject: ["contents": [["parts": [["text": prompt]]]]])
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
