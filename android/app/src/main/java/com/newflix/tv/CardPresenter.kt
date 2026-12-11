package com.newflix.tv

import android.graphics.drawable.ColorDrawable
import android.view.ViewGroup
import androidx.core.content.ContextCompat
import androidx.leanback.widget.ImageCardView
import androidx.leanback.widget.Presenter
import com.bumptech.glide.Glide
import com.bumptech.glide.load.resource.drawable.DrawableTransitionOptions

class CardPresenter : Presenter() {
    override fun onCreateViewHolder(parent: ViewGroup): ViewHolder {
        val card = ImageCardView(parent.context).apply {
            isFocusable = true
            isFocusableInTouchMode = true
            setMainImageDimensions(
                parent.resources.getDimensionPixelSize(R.dimen.card_width),
                parent.resources.getDimensionPixelSize(R.dimen.card_height),
            )
            infoVisibility = ImageCardView.CARD_REGION_VISIBLE_ALWAYS
            setInfoAreaBackgroundColor(
                ContextCompat.getColor(context, R.color.newflix_bg_elevated),
            )
            setBackgroundColor(ContextCompat.getColor(context, R.color.newflix_card))
        }
        return ViewHolder(card)
    }

    override fun onBindViewHolder(viewHolder: ViewHolder, item: Any?) {
        val media = item as CatalogItem
        val card = viewHolder.view as ImageCardView
        card.titleText = media.title
        card.contentText = when {
            media.type == "action" -> media.subtitle.orEmpty()
            media.isDownloading -> "Downloading ${media.progressPercent ?: 0}%"
            !media.subtitle.isNullOrBlank() -> media.subtitle
            media.year != null -> media.year.toString()
            else -> media.type.replaceFirstChar { it.uppercase() }
        }

        val placeholder = ColorDrawable(ContextCompat.getColor(card.context, R.color.newflix_card))
        card.mainImage = placeholder

        val poster = ApiClient(card.context).absoluteUrl(media.posterUrl)
        if (!poster.isNullOrBlank()) {
            Glide.with(card.context.applicationContext)
                .load(poster)
                .centerCrop()
                .placeholder(placeholder)
                .error(placeholder)
                .transition(DrawableTransitionOptions.withCrossFade(160))
                .into(card.mainImageView)
        }
    }

    override fun onUnbindViewHolder(viewHolder: ViewHolder) {
        val card = viewHolder.view as ImageCardView
        try {
            Glide.with(card.context.applicationContext).clear(card.mainImageView)
        } catch (_: Exception) {
        }
        card.badgeImage = null
        card.mainImage = null
    }
}
