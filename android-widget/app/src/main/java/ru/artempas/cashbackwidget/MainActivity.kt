package ru.artempas.cashbackwidget

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.runBlocking
import ru.artempas.cashbackwidget.core.CashbackStore
import ru.artempas.cashbackwidget.core.CashbackSync
import ru.artempas.cashbackwidget.core.CashbackSyncWorker
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private lateinit var urlInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var statusView: TextView
    private val executor = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = CashbackStore.prefs(this)
        val pad = (20 * resources.displayMetrics.density).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        root.addView(
            TextView(this).apply {
                text = "Кэшбэк по картам"
                textSize = 22f
            },
        )
        root.addView(
            TextView(this).apply {
                text =
                    "Адрес приложения и токен из «Настройки → Доступ по MCP». " +
                        "Виджет обновляется в фоне каждые 6 часов."
                textSize = 14f
                setPadding(0, pad / 4, 0, pad / 2)
            },
        )
        root.addView(TextView(this).apply { text = "Адрес сервера" })
        urlInput = EditText(this).apply {
            hint = "https://budget-analytics.artempas.ru"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(
                prefs.getString(
                    CashbackStore.KEY_BASE_URL,
                    "https://budget-analytics.artempas.ru",
                ),
            )
        }
        root.addView(urlInput)
        root.addView(
            TextView(this).apply {
                text = "Токен MCP"
                setPadding(0, pad / 2, 0, 0)
            },
        )
        tokenInput = EditText(this).apply {
            hint = "zmcp_…"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setText(prefs.getString(CashbackStore.KEY_TOKEN, ""))
        }
        root.addView(tokenInput)
        root.addView(
            Button(this).apply {
                text = "Сохранить и обновить"
                setOnClickListener { saveAndSync() }
            },
        )
        statusView = TextView(this).apply { setPadding(0, pad / 2, 0, 0) }
        root.addView(statusView)
        setContentView(root)
        refreshStatus()
    }

    override fun onResume() {
        super.onResume()
        if (::statusView.isInitialized) refreshStatus()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun saveAndSync() {
        val url = urlInput.text.toString().trim().trimEnd('/')
        val token = tokenInput.text.toString().trim()
        CashbackStore.prefs(this)
            .edit()
            .putString(CashbackStore.KEY_BASE_URL, url)
            .putString(CashbackStore.KEY_TOKEN, token)
            .apply()
        CashbackSyncWorker.schedule(this)
        statusView.text = "Обновляю…"
        executor.execute {
            runBlocking { CashbackSync.sync(applicationContext) }
            runOnUiThread { refreshStatus() }
        }
    }

    private fun refreshStatus() {
        val prefs = CashbackStore.prefs(this)
        val updated = prefs.getLong(CashbackStore.KEY_UPDATED_AT, 0L)
        val error = prefs.getString(CashbackStore.KEY_LAST_ERROR, null)
        val period = prefs.getString(CashbackStore.KEY_PERIOD, null)
        val rowsCount = CashbackStore.read(this).rows.size
        statusView.text = when {
            error != null -> "Ошибка: $error"
            updated > 0 ->
                "Обновлено " +
                    SimpleDateFormat("dd.MM.yyyy HH:mm", Locale.forLanguageTag("ru"))
                        .format(Date(updated)) +
                    (if (!period.isNullOrBlank()) " · $period" else "") +
                    " · категорий: $rowsCount"

            else -> "Данных ещё нет — нажмите «Сохранить и обновить»"
        }
    }
}
