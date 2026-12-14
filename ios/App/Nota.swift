import SwiftUI
import WebKit

@main
struct NotaApp: App {
    var body: some Scene {
        WindowGroup { BrowserView().preferredColorScheme(.dark) }
    }
}

struct BrowserView: View {
    @StateObject private var site = StudyBrowser()
    @State private var settings = false
    @State private var confirm = false
    @Environment(\.scenePhase) var phase
    let lime = Color(red:0.77,green:0.96,blue:0.54)
    var body: some View {
        VStack(spacing:8) {
            HStack {
                Menu("Nota") {
                    Button("Всеосвіта") { site.open("vseosvita.ua") }
                    Button("На Урок") { site.open("naurok.com.ua") }
                    Button("Обновить") { site.stop(); site.web.reload() }
                }.bold()
                Button { site.stop(); site.web.goBack() } label: { Image(systemName:"chevron.left") }
                TextField("Ссылка на тест",text:$site.address).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
                    .onSubmit { site.open(site.address) }.accessibilityIdentifier("address")
                Button { site.open(site.address) } label: { Image(systemName:"arrow.right.circle.fill") }
                Button { settings = true } label: { Image(systemName:"gearshape") }.accessibilityIdentifier("settings")
            }.padding(.horizontal,12)
            SiteView(web:site.web)
            if !site.message.isEmpty {
                ScrollView { Text(site.message).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }
                    .frame(maxHeight:65).padding(.horizontal)
            }
            HStack {
                Button(site.busy ? "Стоп" : "Решить") {
                    if site.busy { site.stop() }
                    else if site.key.isEmpty { settings = true }
                    else { site.run("solve") }
                }.accessibilityIdentifier("solve").buttonStyle(PanelButton(color:site.busy ? .orange : lime))
                Button(site.naurok ? "Відповісти" : "Далее") { site.run("next") }
                    .accessibilityIdentifier("next").buttonStyle(PanelButton(color:.white.opacity(0.15))).disabled(site.busy)
                Button(site.automatic ? "Стоп" : "Авто") {
                    if site.automatic { site.stop() }
                    else if site.key.isEmpty { settings = true }
                    else { confirm = true }
                }.buttonStyle(PanelButton(color:.purple.opacity(0.35))).disabled(site.busy && !site.automatic)
            }.padding(.horizontal,10)
        }.padding(.vertical,8).background(Color(white:0.1)).tint(lime)
        .onAppear {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-fixture") { site.key = "test" }
            #endif
            if site.web.url == nil { site.open(site.address) }
        }
        .onChange(of:phase) { value in if value == .background && site.busy { site.stop() } }
        .alert("Запустить автоответы?",isPresented:$confirm) {
            Button("Начать") { site.run("auto") }
            Button("Отмена",role:.cancel) {}
        } message: { Text("Nota будет отправлять ответы на сайт и переходить дальше. Gemini может ошибаться. Для остановки нажмите «Стоп».") }
        .sheet(isPresented:$settings) {
            NavigationStack {
                Form {
                    Section("Gemini") {
                        SecureField("Ключ API",text:$site.key).textInputAutocapitalization(.never).autocorrectionDisabled()
                        Text("Вопросы и изображения отправляются Google Gemini при решении. Ключ хранится в памяти приложения.")
                    }
                    Section("Как пройти тест") {
                        Text("Вставьте ссылку или выберите сайт в меню Nota. «Решить» отмечает ответ на странице. Проверьте выбор и нажмите «Далее» или «Відповісти».")
                    }
                }.navigationTitle("Nota").toolbar { Button("Готово") { settings = false } }
            }
        }
    }
}

struct PanelButton: ButtonStyle {
    let color: Color
    func makeBody(configuration:Configuration) -> some View {
        configuration.label.font(.headline).lineLimit(1).minimumScaleFactor(0.7)
            .frame(maxWidth:.infinity,minHeight:48).foregroundColor(color == .orange || color == Color(red:0.77,green:0.96,blue:0.54) ? .black : .white)
            .background(color,in:RoundedRectangle(cornerRadius:16)).opacity(configuration.isPressed ? 0.6 : 1)
    }
}
