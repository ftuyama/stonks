// Stonks.app: ícone no Dock que sobe o `stonks serve` e abre o painel no navegador.
// O processo do servidor é filho deste app, então sair do app encerra o painel.
import AppKit

private let port: UInt16 = 8787
private let defaultRoot = FileManager.default.homeDirectoryForCurrentUser.path

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var child: Process?
    private var ownsServer = false
    private var pollTimer: Timer?
    private var waited = 0.0
    private var terminating = false

    private var root: URL {
        let path = Bundle.main.object(forInfoDictionaryKey: "STONKS_ROOT") as? String ?? defaultRoot
        return URL(fileURLWithPath: path)
    }

    private var panelURL: URL {
        URL(string: "http://127.0.0.1:\(port)/")!
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        if portIsOpen() {
            probeStatus { verdict in
                switch verdict {
                case .stonks:
                    self.ownsServer = true
                    self.openPanel()
                case .other(let detail):
                    self.fail("A porta \(port) está ocupada por outro processo.", detail)
                }
            }
            return
        }
        startServer()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openPanel()
        return true
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        terminating = true
        pollTimer?.invalidate()
        stopServer()
    }

    @objc private func openPanel() {
        NSWorkspace.shared.open(panelURL)
    }

    // MARK: - servidor

    private func startServer() {
        let binary = root.appendingPathComponent(".venv/bin/stonks").path
        guard FileManager.default.isExecutableFile(atPath: binary) else {
            fail(
                "O ambiente Python não foi encontrado.",
                "Rode `uv sync` em \(root.path) e abra o Stonks de novo."
            )
            return
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: binary)
        process.arguments = ["serve", "--no-open"]
        process.currentDirectoryURL = root
        do {
            let log = try openLog()
            process.standardOutput = log
            process.standardError = log
            process.terminationHandler = { [weak self] proc in
                DispatchQueue.main.async { self?.serverExited(status: proc.terminationStatus) }
            }
            try process.run()
        } catch {
            fail("Não foi possível subir o servidor.", error.localizedDescription)
            return
        }
        child = process
        ownsServer = true
        awaitServer()
    }

    private func awaitServer() {
        waited = 0
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] timer in
            guard let self else {
                timer.invalidate()
                return
            }
            self.waited += 0.2
            if self.portIsOpen() || self.waited >= 10 {
                timer.invalidate()
                self.openPanel()
            }
        }
    }

    private func serverExited(status: Int32) {
        guard !terminating else { return }
        child = nil
        ownsServer = false
        pollTimer?.invalidate()
        fail("O servidor do Stonks parou.", "Código de saída \(status). Veja ~/Library/Logs/stonks.log.")
    }

    private func stopServer() {
        guard ownsServer else { return }
        if let process = child {
            guard process.isRunning else { return }
            process.terminate()
            let deadline = Date().addingTimeInterval(3)
            while process.isRunning && Date() < deadline {
                usleep(80_000)
            }
            if process.isRunning {
                kill(process.processIdentifier, SIGKILL)
            }
        } else {
            killPortOwner()
        }
    }

    /// Servidor adotado (começado por fora ou sobrevivente de um quit forçado).
    private func killPortOwner() {
        let lsof = Process()
        lsof.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        lsof.arguments = ["-tiTCP:\(port)", "-sTCP:LISTEN"]
        let pipe = Pipe()
        lsof.standardOutput = pipe
        lsof.standardError = FileHandle.nullDevice
        guard (try? lsof.run()) != nil else { return }
        lsof.waitUntilExit()
        let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        for line in text.split(separator: "\n") {
            if let pid = Int32(line.trimmingCharacters(in: .whitespaces)) {
                kill(pid, SIGTERM)
            }
        }
    }

    // MARK: - ui

    private func buildMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: "Abrir painel", action: #selector(openPanel), keyEquivalent: "o"
        ).target = self
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "Sair do Stonks", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"
        )
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)
        NSApp.mainMenu = mainMenu
    }

    /// O alerta só fica de pé quando o app já está ativo: solto a partir de um
    /// ciclo do run loop em vez de abrir no meio do launch.
    private func fail(_ message: String, _ detail: String) {
        writeLog("[app] \(message) \(detail)")
        DispatchQueue.main.async {
            if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = message
            alert.informativeText = detail
            alert.addButton(withTitle: "OK")
            alert.runModal()
            NSApp.terminate(nil)
        }
    }

    private func writeLog(_ line: String) {
        guard let handle = try? openLog() else { return }
        handle.write(Data("[\(Date())] \(line)\n".utf8))
        try? handle.close()
    }

    // MARK: - rede

    private func portIsOpen() -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 { return false }
        defer { close(fd) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddr in
                connect(fd, sockaddr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return result == 0
    }

    private enum Verdict {
        case stonks
        case other(String)
    }

    private func probeStatus(completion: @escaping (Verdict) -> Void) {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/status") else {
            completion(.other("endereço inválido"))
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 2
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { data, _, error in
            var verdict = Verdict.other("não respondeu como o Stonks")
            if let data,
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               object["ready"] is Bool, object["phase"] is String {
                verdict = .stonks
            } else if let error {
                verdict = .other(error.localizedDescription)
            }
            DispatchQueue.main.async { completion(verdict) }
        }.resume()
    }

    private func openLog() throws -> FileHandle {
        let logs = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs", isDirectory: true)
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        let path = logs.appendingPathComponent("stonks.log")
        if !FileManager.default.fileExists(atPath: path.path) {
            FileManager.default.createFile(atPath: path.path, contents: nil)
        }
        let attributes = try? FileManager.default.attributesOfItem(atPath: path.path)
        let size = (attributes?[.size] as? Int) ?? 0
        if size > 1_000_000 {
            let previous = logs.appendingPathComponent("stonks.log.1")
            try? FileManager.default.removeItem(at: previous)
            try? FileManager.default.moveItem(at: path, to: previous)
            FileManager.default.createFile(atPath: path.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: path)
        try handle.seekToEnd()
        return handle
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
