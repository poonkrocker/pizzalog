package app.pizzalog.pos;

import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private long lastBackPressMs = 0L;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TcpPrinterPlugin.class);
        super.onCreate(savedInstanceState);
        // Mantener pantalla encendida en caja / cocina (KDS)
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Manejo seguro del botón físico/gestual Atrás: navega en historial WebView
        // y exige doble pulsación en pantalla raíz para evitar cierres accidentales en caja.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPressMs < 2000L) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                } else {
                    lastBackPressMs = now;
                    Toast.makeText(
                        MainActivity.this,
                        "Presioná Atrás otra vez para salir",
                        Toast.LENGTH_SHORT
                    ).show();
                }
            }
        });
    }
}
