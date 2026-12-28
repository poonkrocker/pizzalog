package app.pizzalog.pos;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Plugin nativo Capacitor para impresión térmica ESC/POS directa por Red (TCP/IP puerto 9100).
 * Ejecuta la conexión en un hilo dedicado para no bloquear el WebView.
 */
@CapacitorPlugin(name = "TcpPrinter")
public class TcpPrinterPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void send(PluginCall call) {
        String hostRaw = call.getString("host", "");
        String host = hostRaw != null ? hostRaw.trim() : "";
        Integer portObj = call.getInt("port", 9100);
        int port = portObj != null ? portObj : 9100;
        String dataBase64 = call.getString("dataBase64", "");
        Integer timeoutObj = call.getInt("timeoutMs", 4000);
        int timeoutMs = timeoutObj != null ? Math.max(1000, timeoutObj) : 4000;

        if (host.isEmpty()) {
            call.reject("Indicá la IP de la impresora de red.");
            return;
        }
        if (dataBase64 == null || dataBase64.isEmpty()) {
            call.reject("No hay datos para imprimir.");
            return;
        }

        executor.execute(() -> {
            Socket socket = null;
            try {
                byte[] bytes = Base64.decode(dataBase64, Base64.DEFAULT);
                socket = new Socket();
                socket.connect(new InetSocketAddress(host, port), timeoutMs);
                socket.setSoTimeout(timeoutMs);
                OutputStream os = socket.getOutputStream();
                os.write(bytes);
                os.flush();
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("bytes", bytes.length);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("No se pudo imprimir en " + host + ":" + port + " (" + e.getMessage() + ")");
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
