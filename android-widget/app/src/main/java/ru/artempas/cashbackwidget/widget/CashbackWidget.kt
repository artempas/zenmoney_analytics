package ru.artempas.cashbackwidget.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import ru.artempas.cashbackwidget.MainActivity
import ru.artempas.cashbackwidget.core.CashbackStore
import ru.artempas.cashbackwidget.core.CashbackSync
import ru.artempas.cashbackwidget.core.WidgetData
import ru.artempas.cashbackwidget.core.WidgetRow
import java.util.Locale

private val surface = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF1B1D22))
private val onSurface = ColorProvider(day = Color(0xFF111827), night = Color(0xFFE5E7EB))
private val subtle = ColorProvider(day = Color(0xFF6B7280), night = Color(0xFF9CA3AF))
private val accent = ColorProvider(day = Color(0xFF2563EB), night = Color(0xFF60A5FA))

private val MONTHS = listOf(
    "январь", "февраль", "март", "апрель", "май", "июнь",
    "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
)

class CashbackWidget : GlanceAppWidget() {
    override val sizeMode: SizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val data = CashbackStore.read(context)
        provideContent { CashbackContent(data) }
    }
}

class CashbackWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CashbackWidget()
}

class RefreshAction : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters,
    ) {
        CashbackSync.sync(context)
    }
}

@Composable
private fun CashbackContent(data: WidgetData) {
    val size = LocalSize.current
    val maxRows = ((size.height.value - 46f) / 21f).toInt().coerceIn(1, 8)
    val title = listOfNotNull("Кэшбэк", periodLabel(data.period).takeIf { it.isNotEmpty() })
        .joinToString(" · ")

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(surface)
            .cornerRadius(20.dp)
            .padding(12.dp)
            .clickable(actionStartActivity<MainActivity>()),
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = title,
                modifier = GlanceModifier.defaultWeight(),
                style = TextStyle(color = onSurface, fontSize = 14.sp, fontWeight = FontWeight.Bold),
                maxLines = 1,
            )
            Text(
                text = "↻",
                modifier = GlanceModifier
                    .padding(horizontal = 6.dp, vertical = 2.dp)
                    .clickable(actionRunCallback<RefreshAction>()),
                style = TextStyle(color = accent, fontSize = 16.sp, fontWeight = FontWeight.Bold),
                maxLines = 1,
            )
        }
        Spacer(modifier = GlanceModifier.height(6.dp))

        when {
            data.rows.isEmpty() && data.error != null -> Text(
                text = "Ошибка: ${data.error}",
                style = TextStyle(color = subtle, fontSize = 12.sp),
                maxLines = 2,
            )

            data.rows.isEmpty() -> Text(
                text = "Данных пока нет. Откройте приложение и нажмите «Сохранить и обновить».",
                style = TextStyle(color = subtle, fontSize = 12.sp),
                maxLines = 2,
            )

            else -> data.rows.take(maxRows).forEach { row ->
                CashbackRow(row)
                Spacer(modifier = GlanceModifier.height(4.dp))
            }
        }
    }
}

@Composable
private fun CashbackRow(row: WidgetRow) {
    Row(
        modifier = GlanceModifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = row.category,
            modifier = GlanceModifier.defaultWeight(),
            style = TextStyle(color = onSurface, fontSize = 13.sp),
            maxLines = 1,
        )
        Spacer(modifier = GlanceModifier.width(6.dp))
        Text(
            text = row.bank,
            style = TextStyle(color = subtle, fontSize = 11.sp),
            maxLines = 1,
        )
        Spacer(modifier = GlanceModifier.width(6.dp))
        Text(
            text = formatPercent(row.percent),
            style = TextStyle(color = accent, fontSize = 13.sp, fontWeight = FontWeight.Bold),
            maxLines = 1,
        )
    }
}

private fun formatPercent(value: Double): String {
    val rounded = Math.round(value * 10.0) / 10.0
    return if (rounded % 1.0 == 0.0) {
        "${rounded.toInt()}%"
    } else {
        String.format(Locale.ROOT, "%.1f%%", rounded)
    }
}

/** "2027-01" → "Январь 2027" */
private fun periodLabel(period: String?): String {
    if (period.isNullOrBlank()) return ""
    val parts = period.split("-")
    val monthIndex = parts.getOrNull(1)?.toIntOrNull()?.minus(1) ?: return period
    val month = MONTHS.getOrNull(monthIndex) ?: return period
    val year = parts.getOrNull(0) ?: ""
    return "${month.replaceFirstChar { it.uppercase() }} $year".trim()
}
