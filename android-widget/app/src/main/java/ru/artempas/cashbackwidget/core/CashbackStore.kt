package ru.artempas.cashbackwidget.core

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

data class WidgetRow(
    val category: String,
    val percent: Double,
    val bank: String,
    val card: String,
    val note: String?,
)

data class WidgetData(
    val period: String?,
    val rows: List<WidgetRow>,
    val updatedAt: Long,
    val error: String?,
)

object CashbackStore {
    const val KEY_BASE_URL = "base_url"
    const val KEY_TOKEN = "token"
    const val KEY_UPDATED_AT = "updated_at"
    const val KEY_LAST_ERROR = "last_error"
    const val KEY_PERIOD = "period"
    private const val KEY_ROWS = "rows"

    fun prefs(context: Context): SharedPreferences =
        context.getSharedPreferences("cashback_settings", Context.MODE_PRIVATE)

    fun saveRows(context: Context, period: String, rows: List<WidgetRow>) {
        val array = JSONArray()
        rows.forEach { row ->
            array.put(
                JSONObject().apply {
                    put("category", row.category)
                    put("percent", row.percent)
                    put("bank", row.bank)
                    put("card", row.card)
                    put("note", row.note ?: JSONObject.NULL)
                },
            )
        }
        prefs(context)
            .edit()
            .putString(KEY_ROWS, array.toString())
            .putString(KEY_PERIOD, period)
            .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
            .remove(KEY_LAST_ERROR)
            .apply()
    }

    fun saveError(context: Context, message: String) {
        prefs(context).edit().putString(KEY_LAST_ERROR, message).apply()
    }

    fun read(context: Context): WidgetData {
        val prefs = prefs(context)
        val rows = mutableListOf<WidgetRow>()
        val raw = prefs.getString(KEY_ROWS, null)
        if (!raw.isNullOrBlank()) {
            val array = JSONArray(raw)
            for (i in 0 until array.length()) {
                val item = array.getJSONObject(i)
                rows.add(
                    WidgetRow(
                        category = item.getString("category"),
                        percent = item.getDouble("percent"),
                        bank = item.optString("bank"),
                        card = item.optString("card"),
                        note = if (item.isNull("note")) null else item.optString("note"),
                    ),
                )
            }
        }
        return WidgetData(
            period = prefs.getString(KEY_PERIOD, null),
            rows = rows,
            updatedAt = prefs.getLong(KEY_UPDATED_AT, 0L),
            error = prefs.getString(KEY_LAST_ERROR, null),
        )
    }
}
