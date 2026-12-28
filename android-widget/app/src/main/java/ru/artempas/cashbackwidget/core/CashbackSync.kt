package ru.artempas.cashbackwidget.core

import android.content.Context
import androidx.glance.appwidget.updateAll
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import ru.artempas.cashbackwidget.widget.CashbackWidget
import java.net.HttpURLConnection
import java.net.URL

object CashbackSync {
    /**
     * Fetches the latest month's categories, keeps the best card per category
     * and asks the home screen widget to redraw. Returns true on success.
     */
    suspend fun sync(context: Context): Boolean {
        val prefs = CashbackStore.prefs(context)
        val baseUrl = prefs.getString(CashbackStore.KEY_BASE_URL, null)?.trim()?.trimEnd('/')
        val token = prefs.getString(CashbackStore.KEY_TOKEN, null)?.trim()
        if (baseUrl.isNullOrEmpty() || token.isNullOrEmpty()) {
            CashbackStore.saveError(context, "не заданы адрес или токен")
            updateWidget(context)
            return false
        }
        return try {
            val body = withContext(Dispatchers.IO) { fetch(baseUrl, token) }
            val json = JSONObject(body)
            val periods = json.optJSONArray("periods")
            if (periods == null || periods.length() == 0) {
                CashbackStore.saveRows(context, "", emptyList())
            } else {
                val period = periods.getString(0)
                val best = LinkedHashMap<String, WidgetRow>()
                val snapshots = json.optJSONArray("snapshots")
                if (snapshots != null) {
                    for (i in 0 until snapshots.length()) {
                        val snapshot = snapshots.getJSONObject(i)
                        if (snapshot.optString("period") != period) continue
                        val categories = snapshot.optJSONArray("categories") ?: continue
                        for (j in 0 until categories.length()) {
                            val category = categories.getJSONObject(j)
                            val name = category.optString("name")
                            val row = WidgetRow(
                                category = name,
                                percent = category.optDouble("percent", 0.0),
                                bank = snapshot.optString("bank"),
                                card = snapshot.optString("cardName"),
                                note = if (category.isNull("note")) null else category.optString("note"),
                            )
                            val key = name.trim().lowercase().replace('ё', 'е')
                            val previous = best[key]
                            if (previous == null || row.percent > previous.percent) best[key] = row
                        }
                    }
                }
                CashbackStore.saveRows(context, period, best.values.sortedByDescending { it.percent })
            }
            updateWidget(context)
            true
        } catch (e: Exception) {
            CashbackStore.saveError(context, e.message ?: e.javaClass.simpleName)
            updateWidget(context)
            false
        }
    }

    private fun fetch(baseUrl: String, token: String): String {
        val connection = URL("$baseUrl/api/cashback").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 15_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Accept", "application/json")
            val code = connection.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("сервер ответил $code")
            }
            return connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    private suspend fun updateWidget(context: Context) {
        try {
            CashbackWidget().updateAll(context)
        } catch (_: Exception) {
            // No widget placed on the home screen yet.
        }
    }
}
